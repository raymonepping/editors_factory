// test/evidence-access.test.js — evidence is for signed-in humans and the
// agents, and no other web page may read or drive the API.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { API_BASE, AGENT_D_TOKEN, CLI_TOKEN, apiFetch } from "./helpers/env.js";

const UI_ORIGIN = "http://localhost:3000";
const PROTECTED = [
  "/api/events/history",
  "/api/findings",
  "/api/factory-state",
  "/api/factory-records",
  "/api/authority",
  "/api/demo/mode",
  "/api/demo/workflow-mode",
  "/api/demo/fault-injection-mode",
  "/api/demo/authority-mechanism",
];

/** Status and headers of the stream, without reading it. */
async function openStream(headers = {}) {
  const controller = new AbortController();
  const res = await fetch(`${API_BASE}/api/events/stream`, {
    headers,
    signal: controller.signal,
  });
  controller.abort();
  return res.status;
}

describe("evidence access", () => {
  for (const path of PROTECTED) {
    test(`GET ${path} needs a session`, async () => {
      assert.equal((await apiFetch(path)).status, 401);
      assert.equal((await apiFetch(path, { token: "forged" })).status, 401);
      assert.equal((await apiFetch(path, { cliToken: CLI_TOKEN })).status, 200);
    });
  }

  test("the event stream takes an agent's own token or a session, nothing else", async () => {
    assert.equal(await openStream(), 401);
    assert.equal(await openStream({ Authorization: "Bearer forged" }), 401);
    assert.equal(
      await openStream({ Authorization: `Bearer ${AGENT_D_TOKEN}` }),
      200,
    );
    assert.equal(await openStream({ "X-Factory-Cli-Token": CLI_TOKEN }), 200);
  });

  test("/api/health stays open and names no credential", async () => {
    const { status, data } = await apiFetch("/api/health");
    assert.equal(status, 200);
    assert.deepEqual(data, {
      status: "ok",
      vault: { ok: true },
      db: { ok: true },
    });
  });

  test("CORS allows the dashboard and no other origin", async () => {
    const allowed = async (origin) =>
      (
        await fetch(`${API_BASE}/api/health`, { headers: { Origin: origin } })
      ).headers.get("access-control-allow-origin");
    assert.equal(await allowed(UI_ORIGIN), UI_ORIGIN);
    for (const origin of [
      "https://example.com",
      "http://localhost:8085",
      "null",
    ])
      assert.equal(await allowed(origin), null, origin);
  });

  test("another origin cannot send a command, even with a valid credential", async () => {
    const res = await fetch(`${API_BASE}/api/demo/workflow-mode`, {
      method: "PUT",
      headers: {
        Origin: "http://localhost:8085",
        "Content-Type": "application/json",
        "X-Factory-Cli-Token": CLI_TOKEN,
      },
      body: JSON.stringify({ workflowMode: "not-a-mode" }),
    });
    assert.equal(res.status, 403);
  });
});
