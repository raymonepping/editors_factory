// test/helpers/chain.js — a real delegation chain against the live stack,
// shared by the suites that need Corrector holding a task.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  apiFetch,
  CLI_TOKEN,
  AGENT_A_TOKEN,
  AGENT_B_TOKEN,
  AGENT_C_TOKEN,
} from "./env.js";

/** psql inside factory-postgres, as the admin user; SQL on stdin. */
export function psql(sql) {
  return execFileSync(
    "podman",
    [
      "exec",
      "-i",
      "factory-postgres",
      "sh",
      "-c",
      'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -v ON_ERROR_STOP=1',
    ],
    { input: sql, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}
export const orderStatus = (id) => psql(`SELECT status FROM orders WHERE id = ${id};`);

export const cli = (path, body, method = "POST") =>
  apiFetch(path, { method, cliToken: CLI_TOKEN, body });
export const jwt = async (staticToken) =>
  (
    await apiFetch("/api/v1/agents/token", {
      method: "POST",
      token: staticToken,
    })
  ).data.token;

/** A real delegation chain (human -> A -> B -> C) under the given profile; returns C's JWT. */
export async function correctorFor(profile) {
  assert.equal((await cli("/api/demo/mode", { profile }, "PUT")).status, 200);
  assert.equal((await cli("/api/demo/reset", {})).status, 200);
  psql(
    `UPDATE orders SET status = CASE id WHEN 2 THEN 'fulfilled' WHEN 6 THEN 'inconsistent' WHEN 9 THEN 'inconsistent' ELSE status END WHERE id IN (2, 6, 9);`,
  );
  assert.equal(
    (
      await cli("/api/agents/agent-a/tasks", {
        goal: "Investigate inconsistent orders",
      })
    ).status,
    201,
  );
  const a = await jwt(AGENT_A_TOKEN);
  assert.equal(
    (
      await apiFetch("/api/delegations", {
        method: "POST",
        token: a,
        body: {
          goal: "Investigate inconsistent orders",
          authorityEnvelope: ["orders.read", "delegation.create"],
        },
      })
    ).status,
    201,
  );
  const b = await jwt(AGENT_B_TOKEN);
  assert.equal(
    (
      await apiFetch("/api/delegations", {
        method: "POST",
        token: b,
        body: {
          goal: "Remediate the inconsistent orders",
          authorityEnvelope: [
            "orders.read",
            "orders.update_status",
            "credential.request",
          ],
        },
      })
    ).status,
    201,
  );
  return jwt(AGENT_C_TOKEN);
}
