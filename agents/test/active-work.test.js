// test/active-work.test.js — a task that fails, times out or disappears
// must really stop, and must hand its credential back unless its task is
// already gone. Stubs fetch only: no live stack or model needed.

import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { config } from "../src/config.js";
import { handleTask } from "../src/runtime.js";
import { startDagWorker } from "../src/dagWorker.js";
import { beginWork, stopAllWork, WorkStopped } from "../src/activeWork.js";

const identity = { tools: ["get_health"], systemPrompt: () => "test" };
const realFetch = globalThis.fetch;
const realTimeout = config.taskTimeoutMs;
let calls;
let model; // (signal) => Promise<Ollama reply>
let toolStatus;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status });

beforeEach(() => {
  calls = [];
  toolStatus = 200;
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    calls.push({ path, body: init.body ? JSON.parse(init.body) : undefined });
    if (path === "/api/chat") return json(await model(init.signal));
    if (path.endsWith("/agents/token"))
      return json({ token: "t", ttlSeconds: 900 });
    if (path === "/api/actions/health")
      return json({ error: "stub" }, toolStatus);
    return json({ taskId: "task-1", goal: "stub goal" });
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  config.taskTimeoutMs = realTimeout;
});

const count = (path) => calls.filter((c) => c.path === path).length;
const completion = () =>
  calls.find((c) => c.path === "/api/tasks/task-1/complete");
const hang = (signal) =>
  new Promise((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason)),
  );
const callTool = async () => ({
  message: { tool_calls: [{ function: { name: "get_health" } }] },
});

describe("task lifecycle", () => {
  test("a timeout aborts the model call and reports the task as failed", async () => {
    config.taskTimeoutMs = 30;
    model = hang;
    await handleTask(identity, "task-1");
    assert.equal(completion().body.outcome, "failed");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(count("/api/chat"), 1, "no model call after the timeout");
  });

  test("a model error reports the task as failed", async () => {
    model = async () => {
      throw new Error("context exceeded");
    };
    await handleTask(identity, "task-1");
    assert.equal(completion().body.outcome, "failed");
  });

  test("a normal stop reports the task as completed", async () => {
    model = async () => ({ message: { content: "All done." } });
    await handleTask(identity, "task-1");
    assert.equal(completion().body.outcome, "completed");
  });

  test("a reset stops the work without reporting a task that is gone", async () => {
    model = hang;
    const running = handleTask(identity, "task-1");
    await new Promise((r) => setTimeout(r, 20));
    stopAllWork("run ended (reset)");
    await running;
    assert.equal(completion(), undefined);
  });

  test("a 401 from a tool ends the task instead of going back to the model", async () => {
    model = callTool;
    toolStatus = 401;
    await handleTask(identity, "task-1");
    assert.equal(count("/api/chat"), 1);
    assert.equal(completion(), undefined);
  });

  test("a 403 is a normal tool result: the model gets to react", async () => {
    let turn = 0;
    toolStatus = 403;
    model = async () =>
      ++turn === 1 ? callTool() : { message: { content: "Denied, stopping." } };
    await handleTask(identity, "task-1");
    assert.equal(count("/api/chat"), 2);
    assert.equal(completion().body.outcome, "completed");
  });

  test("one reply hands a task over once", async () => {
    const delegate = { function: { name: "delegate_task", arguments: { agent: "agent-b", goal: "look" } } };
    model = async () => ({ message: { tool_calls: [delegate, delegate] } });
    await handleTask({ ...identity, tools: ["delegate_task"] }, "task-1");
    assert.equal(count("/api/delegations"), 1);
  });

  test("an attempt that is over stops the work for it, and reports nothing", async (t) => {
    let claims = 0;
    const stub = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const { pathname } = new URL(url);
      if (pathname === "/api/dag/tasks/claim")
        return ++claims === 1
          ? json({ nodeId: "n", nodeKey: "triage", attemptId: "a", attemptNumber: 1, attemptToken: "t" })
          : new Response(null, { status: 204 });
      if (pathname.endsWith("/heartbeat")) return json({ error: "stale" }, 409);
      return stub(url, init);
    };
    model = hang;
    const controller = new AbortController();
    t.after(() => controller.abort());
    const worker = startDagWorker({ signal: controller.signal });
    await new Promise((r) => setTimeout(r, 5500)); // the first heartbeat is at 5 s
    assert.equal(claims, 2, "free for the next attempt");
    assert.equal(calls.filter((c) => /attempts/.test(c.path)).length, 0);
    controller.abort();
    await worker;
  });

  test("finished work is no longer stoppable", () => {
    const work = beginWork(1000);
    work.end();
    stopAllWork("later");
    assert.equal(work.signal.aborted, false);
    assert.ok(new WorkStopped("x") instanceof Error);
  });
});
