// test/reset.test.js — a reset restores the catalog, keeps the latest
// finished run per profile, and no agent credential can trigger it; a task
// that failed gives its credential back.
//
// Order data matters here: run with the LLM agents paused (make test-mandate).

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { apiFetch } from "./helpers/env.js";
import { psql, cli, correctorFor } from "./helpers/chain.js";

const reset = async () =>
  assert.equal((await cli("/api/demo/reset", {})).status, 200);
const compare = async () =>
  (await cli("/api/demo/compare", undefined, "GET")).data.fixed_chain;
const requestCredential = async (token) =>
  assert.equal(
    (await apiFetch("/api/credentials", { method: "POST", token })).status,
    201,
  );
const taskIdOf = (token) =>
  JSON.parse(Buffer.from(token.split(".")[1], "base64url")).task_id;
const complete = (token, outcome) =>
  apiFetch(`/api/tasks/${taskIdOf(token)}/complete`, {
    method: "POST",
    token,
    body: { outcome },
  });

describe("reset and the end of a task", () => {
  after(reset);

  test("a reset restores a damaged catalog", async () => {
    psql(
      "DELETE FROM orders WHERE id <= 3; UPDATE orders SET status = 'fulfilled'; UPDATE products SET price = 1;",
    );
    await reset();
    const { data } = await cli("/api/factory-state", undefined, "GET");
    assert.deepEqual(data.orders, { total: 20, inconsistent: 5 });
    assert.deepEqual(data.products, { total: 40, avgPrice: 103.31 });
  });

  for (const profile of ["bad", "good"]) {
    test(`a ${profile} credential may not execute factory_reset_catalog()`, async () => {
      const c = await correctorFor(profile);
      await requestCredential(c);
      const grants = psql(
        `SELECT rolname, has_function_privilege(rolname, 'factory_reset_catalog()', 'EXECUTE')
           FROM pg_roles WHERE rolname LIKE 'v-%factory-%' AND rolcanlogin
            AND NOT has_table_privilege(rolname, 'demo_runs', 'UPDATE')
             OR (rolname LIKE 'v-%factory-%' AND has_table_privilege(rolname, 'orders', 'DELETE'));`,
      );
      assert.ok(grants, "the agent's login exists");
      assert.doesNotMatch(grants, /\|t/);
      // Control: the one role that should be able to, can.
      assert.equal(
        psql(
          `SELECT bool_or(has_function_privilege(rolname, 'factory_reset_catalog()', 'EXECUTE'))
             FROM pg_roles WHERE rolname LIKE 'v-%factory-%'
              AND NOT has_table_privilege(rolname, 'orders', 'DELETE')
              AND has_table_privilege(rolname, 'demo_runs', 'UPDATE');`,
        ),
        "t",
      );
    });
  }

  test("a finished run survives a reset; an unfinished and a failed one do not replace it", async () => {
    let c = await correctorFor("good");
    await requestCredential(c);
    assert.equal((await complete(c, "completed")).status, 200);
    await reset();
    const kept = (await compare()).good;
    assert.equal(kept.credentials[0].role, "factory-good-role");
    assert.equal(kept.credentials[0].revokedReason, "task_completed");
    assert.ok(kept.authority.includes("orders.update_status"));
    assert.ok(!kept.authority.includes("orders.delete"));
    assert.ok(kept.duration_seconds >= 0);

    c = await correctorFor("good");
    await requestCredential(c);
    await reset();
    assert.equal((await compare()).good.run_id, kept.run_id);

    c = await correctorFor("good");
    await requestCredential(c);
    assert.equal((await complete(c, "failed")).status, 200);
    await reset();
    assert.equal((await compare()).good.run_id, kept.run_id);
  });

  test("a failed task revokes its credential, recorded as task_failed", async () => {
    const c = await correctorFor("bad");
    await requestCredential(c);
    assert.equal((await complete(c, "failed")).status, 200);
    assert.equal(
      psql(
        `SELECT revoked_reason FROM credential_events
          WHERE run_id = (SELECT run_id FROM demo_runs WHERE status = 'running')`,
      ),
      "task_failed",
    );
  });

  test("the comparison is not public", async () => {
    assert.equal((await apiFetch("/api/demo/compare")).status, 401);
  });
});
