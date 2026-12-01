// src/index.js — reads AGENT_IDENTITY, loads that identity's module, and
// starts the matching runtime loop. One shared image for agent-a/b/c/d,
// differentiated entirely by env var (prompts/agents/01_01's own design).

import { config } from "./config.js";
import { startTaskRuntime } from "./runtime.js";
import { startObserverRuntime } from "./observerRuntime.js";
import { startDagWorker } from "./dagWorker.js";

const controller = new AbortController();
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    console.log(`[${config.identity}] received ${sig}, shutting down`);
    controller.abort();
    process.exit(0);
  });
}

async function main() {
  const { default: identity } = await import(
    `../identities/${config.identity}.js`
  );

  if (config.identity === "agent-d") {
    await startObserverRuntime(identity, { signal: controller.signal });
  } else {
    // v2 (prompts/v2/02_04): runs beside runtime.js's existing v1 loop,
    // not instead of it — "add beside v1, not inside v1" applies at the
    // agent level too. Each only ever has real work when the backend's
    // own workflow_mode actually routes to it; both are always running.
    await Promise.all([
      startTaskRuntime(identity, { signal: controller.signal }),
      startDagWorker({ signal: controller.signal }),
    ]);
  }
}

main().catch((err) => {
  console.error(`[${config.identity}] fatal error:`, err);
  process.exit(1);
});
