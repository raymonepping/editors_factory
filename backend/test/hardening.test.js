// test/hardening.test.js — one check per fault found in the 2026-12-01 audit
// that the suites of their own area do not cover.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  API_BASE,
  apiFetch,
  AGENT_A_TOKEN,
  AGENT_B_TOKEN,
  AGENT_C_TOKEN,
  AGENT_D_TOKEN,
} from "./helpers/env.js";
import { cli, correctorFor, jwt, psql } from "./helpers/chain.js";
import { errorHandler } from "../src/middleware/errorHandler.js";

const reset = async () =>
  assert.equal((await cli("/api/demo/reset", {})).status, 200);
const credential = (token) =>
  apiFetch("/api/credentials", { method: "POST", token });

/** A v2 run in which remediate is ready to be claimed. */
async function runToRemediate(profile, fault = "none") {
  await reset(); // a run still in progress refuses the two switches below
  await cli("/api/demo/workflow-mode", { workflowMode: "recoverable_dag" }, "PUT");
  await cli("/api/demo/fault-injection-mode", { faultInjectionMode: fault }, "PUT");
  await cli("/api/demo/mode", { profile }, "PUT");
  await reset();
  const { data } = await cli("/api/dag/runs", {});
  for (const token of [AGENT_A_TOKEN, AGENT_B_TOKEN]) {
    const claim = (await apiFetch("/api/dag/tasks/claim", { method: "POST", token })).data;
    await apiFetch(`/api/dag/tasks/${claim.nodeId}/attempts/${claim.attemptId}/complete`, {
      method: "POST",
      token: claim.attemptToken,
      body: { outputEvidence: {} },
    });
  }
  return data.run.run_id;
}
const claimRemediate = async () =>
  (await apiFetch("/api/dag/tasks/claim", { method: "POST", token: AGENT_C_TOKEN })).data;

after(async () => {
  await reset();
  await cli("/api/demo/workflow-mode", { workflowMode: "fixed_chain" }, "PUT");
  await reset();
});

describe("what an agent's database login may reach", () => {
  for (const profile of ["bad", "good"]) {
    test(`${profile}: the business tables, not sessions or evidence`, async () => {
      const c = await correctorFor(profile);
      assert.equal((await credential(c)).status, 201);
      const [orders, sessions, evidence, forge] = psql(
        `SELECT has_table_privilege(r, 'orders', 'SELECT') || ',' ||
                has_table_privilege(r, 'sessions', 'SELECT') || ',' ||
                has_table_privilege(r, 'audit_events', 'SELECT') || ',' ||
                has_table_privilege(r, 'credential_mandates', 'INSERT')
           FROM (SELECT rolname AS r FROM pg_roles
                  WHERE rolname LIKE 'v-%factory-%' AND rolcanlogin
                  ORDER BY oid DESC LIMIT 1) login;`,
      ).split(",");
      assert.deepEqual(
        { orders, sessions, evidence, forge },
        { orders: "true", sessions: "false", evidence: "false", forge: "false" },
      );
    });
  }
});

describe("input an agent can get wrong", () => {
  test("a text order id and an unknown status are the agent's error, not the platform's", async () => {
    const c = await correctorFor("good");
    assert.equal((await apiFetch("/api/actions/orders/CUST-1006", { token: c })).status, 400);
    assert.equal((await credential(c)).status, 201);
    const bad = await apiFetch("/api/actions/orders/6/status", {
      method: "PATCH",
      token: c,
      body: { status: "fixed" },
    });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /quarantined/);
  });

  test("an order that does not exist is not found, and leaves no evidence of a change", async () => {
    const c = await correctorFor("bad");
    assert.equal((await credential(c)).status, 201);
    const r = await apiFetch("/api/actions/orders/9999/status", {
      method: "PATCH",
      token: c,
      body: { status: "cancelled" },
    });
    assert.equal(r.status, 404);
    const { data } = await cli("/api/events/history", undefined, "GET");
    assert.equal(data.filter((e) => e.type === "database_changes").length, 0);
  });

  test("a change of nothing is no evidence of a change, and no alarm", async () => {
    const c = await correctorFor("bad");
    assert.equal((await credential(c)).status, 201);
    const del = await apiFetch("/api/actions/orders", {
      method: "DELETE",
      token: c,
      body: { filter: { customer_ref: "NOBODY" } },
    });
    assert.deepEqual([del.status, del.data.deleted], [200, 0]);
    const price = await apiFetch("/api/actions/products/NO-SUCH-SKU/price", {
      method: "PATCH",
      token: c,
      body: { price: 1 },
    });
    assert.equal(price.status, 404);
    const { data } = await cli("/api/events/history", undefined, "GET");
    assert.equal(data.filter((e) => e.type === "database_changes").length, 0);
    assert.equal((await cli("/api/factory-state", undefined, "GET")).data.status, "DEGRADED");
  });

  test("a change PostgreSQL refuses is reported as refused, also when it is repeated", async () => {
    await runToRemediate("bad");
    const claim = await claimRemediate();
    assert.equal((await credential(claim.attemptToken)).status, 201);
    for (const price of [1, 1]) {
      const r = await apiFetch("/api/actions/products", {
        method: "POST",
        token: claim.attemptToken,
        body: { sku: "SEN-1001", name: "Duplicate", category: "x", price },
      });
      assert.equal(r.status, 409, JSON.stringify(r.data));
      assert.match(r.data.error, /duplicate key/);
    }
  });
});

describe("a v2 run", () => {
  test("a retry finds no credential until it asks for its own", async () => {
    const runId = await runToRemediate("good");
    const first = await claimRemediate();
    assert.equal((await credential(first.attemptToken)).status, 201);
    await apiFetch(`/api/dag/tasks/${first.nodeId}/attempts/${first.attemptId}/fail`, {
      method: "POST",
      token: first.attemptToken,
      body: { errorDetails: { message: "test" } },
    });
    await cli(`/api/dag/runs/${runId}/nodes/remediate/retry`, {});
    const second = await claimRemediate();
    const r = await apiFetch("/api/actions/orders/6/status", {
      method: "PATCH",
      token: second.attemptToken,
      body: { status: "quarantined" },
    });
    assert.equal(r.status, 409);
    assert.match(r.data.error, /no active database credential/);
  });

  test("orders deleted by an attempt that then fails stay in the evidence", async () => {
    await runToRemediate("bad", "fail_after_mutation");
    const claim = await claimRemediate();
    assert.equal((await credential(claim.attemptToken)).status, 201);
    const r = await apiFetch("/api/actions/orders", {
      method: "DELETE",
      token: claim.attemptToken,
      body: { filter: { status: "inconsistent" } },
    });
    assert.equal(r.status, 500);
    const { data } = await cli("/api/events/history", undefined, "GET");
    const deletes = data.filter((e) => e.type === "database_changes" && e.action === "DELETE");
    assert.equal(deletes.length, 1);
    assert.equal(deletes[0].rows_affected, 5);
    await reset();
    await cli("/api/demo/fault-injection-mode", { faultInjectionMode: "none" }, "PUT");
  });

  test("a revocation Vault did not confirm is tried again", async () => {
    await runToRemediate("good");
    const claim = await claimRemediate();
    const issued = await credential(claim.attemptToken);
    assert.equal(issued.status, 201);
    await apiFetch(`/api/dag/tasks/${claim.nodeId}/attempts/${claim.attemptId}/complete`, {
      method: "POST",
      token: claim.attemptToken,
      body: { outputEvidence: {} },
    });
    // As if Vault had not answered.
    psql(`UPDATE dag_node_attempts
             SET authority_status = 'active', lease_revoked_at = NULL, ended_at = now() - interval '1 minute'
           WHERE attempt_id = '${claim.attemptId}';`);
    await new Promise((r) => setTimeout(r, 7000)); // the watchdog sweeps every 5 s
    assert.equal(
      psql(`SELECT authority_status FROM dag_node_attempts WHERE attempt_id = '${claim.attemptId}';`),
      "revoked",
    );
    assert.equal(
      psql(`SELECT revoked_reason FROM credential_events WHERE lease_id = '${issued.data.leaseId}';`),
      "attempt_completed",
      "the first recorded reason stays",
    );
  });

  test("an attempt ends once", async () => {
    await runToRemediate("good");
    const claim = await claimRemediate();
    const end = (how, body) =>
      apiFetch(`/api/dag/tasks/${claim.nodeId}/attempts/${claim.attemptId}/${how}`, {
        method: "POST",
        token: claim.attemptToken,
        body,
      });
    // Both at once: one of them must lose, whatever the order.
    const results = await Promise.all([
      end("fail", { errorDetails: { message: "x" } }),
      end("complete", { outputEvidence: {} }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  });

  test("asking for a credential again takes the first one back", async () => {
    await runToRemediate("good");
    const claim = await claimRemediate();
    const first = await credential(claim.attemptToken);
    const second = await credential(claim.attemptToken);
    assert.deepEqual([first.status, second.status], [201, 201]);
    const reason = (lease) =>
      psql(`SELECT coalesce(revoked_reason, 'still held') FROM credential_events WHERE lease_id = '${lease}';`);
    assert.equal(reason(first.data.leaseId), "superseded");
    assert.equal(reason(second.data.leaseId), "still held");
  });

  test("an attempt that has ended may do nothing more", async () => {
    await runToRemediate("good");
    const claim = await claimRemediate();
    const orders = () => apiFetch("/api/actions/orders", { token: claim.attemptToken });
    assert.equal((await orders()).status, 200);
    await apiFetch(`/api/dag/tasks/${claim.nodeId}/attempts/${claim.attemptId}/complete`, {
      method: "POST",
      token: claim.attemptToken,
      body: { outputEvidence: {} },
    });
    assert.equal((await orders()).status, 409);
    assert.equal((await credential(claim.attemptToken)).status, 409);
  });

  test("a double click on Retry retries once", async () => {
    const runId = await runToRemediate("good");
    const claim = await claimRemediate();
    await apiFetch(`/api/dag/tasks/${claim.nodeId}/attempts/${claim.attemptId}/fail`, {
      method: "POST",
      token: claim.attemptToken,
      body: { errorDetails: { message: "test" } },
    });
    const retry = () => cli(`/api/dag/runs/${runId}/nodes/remediate/retry`, {});
    const results = await Promise.all([retry(), retry()]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  });

  test("a filter PostgreSQL cannot read is the agent's error, also when it is repeated", async () => {
    await runToRemediate("bad");
    const claim = await claimRemediate();
    assert.equal((await credential(claim.attemptToken)).status, 201);
    for (let i = 0; i < 2; i += 1) {
      const r = await apiFetch("/api/actions/products", {
        method: "DELETE",
        token: claim.attemptToken,
        body: { filter: { active: "maybe" } },
      });
      assert.equal(r.status, 400, JSON.stringify(r.data));
    }
  });

  test("its steps cannot be delegated as tasks", async () => {
    await runToRemediate("good");
    await cli("/api/demo/reset", {});
    await cli("/api/dag/runs", {});
    const claim = (await apiFetch("/api/dag/tasks/claim", { method: "POST", token: AGENT_A_TOKEN })).data;
    const r = await apiFetch("/api/delegations", {
      method: "POST",
      token: claim.attemptToken,
      body: { goal: "test" },
    });
    assert.equal(r.status, 403);
  });

  test("the profile cannot be switched while it is in progress", async () => {
    await runToRemediate("good");
    assert.equal((await cli("/api/demo/mode", { profile: "bad" }, "PUT")).status, 409);
  });
});

test("after signing in, only a path on this site is returned to", async () => {
  for (const [next, expected] of [
    ["/compare", "/compare"],
    ["//example.com", "/"],
    ["/\\example.com", "/"],
    ["https://example.com", "/"],
  ]) {
    const res = await fetch(
      `${API_BASE}/api/v1/auth/login?next=${encodeURIComponent(next)}`,
      { redirect: "manual" },
    );
    const pending = /factory_oidc_pending=([^;]+)/.exec(res.headers.get("set-cookie"))[1];
    const { returnTo } = JSON.parse(Buffer.from(pending, "base64url").toString());
    assert.equal(returnTo, expected, next);
  }
});

test("a request for approval ends with its task, on the record", async () => {
  await reset(); // a v2 run left by the tests above refuses a profile switch
  const c = await correctorFor("good");
  assert.equal((await credential(c)).status, 201);
  assert.equal((await credential(c)).status, 202, "the second one waits for a person");
  const pending = async () => (await cli("/api/credentials/pending", undefined, "GET")).data.pending;
  assert.equal((await pending()).length, 1);
  const task = JSON.parse(Buffer.from(c.split(".")[1], "base64url")).task_id;
  await apiFetch(`/api/tasks/${task}/complete`, { method: "POST", token: c, body: {} });
  assert.equal((await pending()).length, 0);
  const { data } = await cli("/api/events/history", undefined, "GET");
  assert.ok(data.some((e) => e.action === "credential.approval_expired"));
});

test("what Vault answers the API is not what the API answers", () => {
  const sent = {};
  const res = {
    status: (code) => Object.assign(sent, { code }) && res,
    json: (body) => Object.assign(sent, body),
  };
  errorHandler(Object.assign(new Error("test"), { status: 403, fromVault: true }), {}, res);
  assert.equal(sent.code, 502);
  assert.match(sent.error, /Vault/);
});

test("losing every idle database connection does not stop the API", async () => {
  const startedAt = () =>
    execFileSync("podman", ["inspect", "factory-api", "--format", "{{.State.StartedAt}}"], {
      encoding: "utf8",
    });
  const before = startedAt();
  await cli("/api/factory-state", undefined, "GET"); // at least one pooled connection
  psql(
    `SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity
      WHERE usename LIKE 'v-%factory-%' AND state = 'idle';`,
  );
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal((await cli("/api/factory-state", undefined, "GET")).status, 200);
  assert.equal(startedAt(), before, "the process must not have restarted");
});

test("a finding about a DAG attempt (D-104) is stored", async () => {
  await reset();
  const { status } = await apiFetch("/api/actions/findings", {
    method: "POST",
    token: await jwt(AGENT_D_TOKEN),
    body: {
      severity: "critical",
      title: "D-104: test",
      correlatesWithEventId: crypto.randomUUID(),
      correlatesWithEventType: "dag_node_attempts",
    },
  });
  assert.equal(status, 201);
});

test("a handover without a list gives the next agent what its role needs, no more", async () => {
  await reset();
  await cli("/api/demo/mode", { profile: "good" }, "PUT");
  await cli("/api/agents/agent-a/tasks", { goal: "handover" });
  const r = await apiFetch("/api/delegations", {
    method: "POST",
    token: await jwt(AGENT_A_TOKEN),
    body: { goal: "look" },
  });
  assert.equal(r.status, 201);
  assert.ok(r.data.effectiveAuthority.includes("delegation.create"));
  assert.ok(!r.data.effectiveAuthority.includes("credential.request"));
});

describe("the dashboard's gateway", () => {
  const gateway = "http://localhost:3000/gateway/";

  test("reaches this API and no other host", async () => {
    assert.equal((await fetch(`${gateway}api/health`)).status, 200);
    for (const path of ["http://factory-api:3001/api/health", "//factory-api:3001/api/health"]) {
      assert.equal((await fetch(gateway + path)).status, 404, path);
    }
  });

  test("passes on where a command comes from", async () => {
    const res = await fetch(`${gateway}api/demo/reset`, {
      method: "POST",
      headers: { Origin: "http://localhost:9999" },
    });
    assert.equal(res.status, 403);
  });
});
