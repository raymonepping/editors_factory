import express from "express";
import { startTracing } from "./tracing.js";
import { validateConfigOnBoot, config } from "./config.js";
import { initDbPool } from "./db.js";
import { loadSecretsFromVault } from "./vault.js";
import { requestLogger } from "./middleware/requestLogger.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { authRouter, requireHumanSession } from "./auth/index.js";
import { cleanupRunCredentials } from "./services/revocation.js";
import { healthRouter } from "./routes/health.js";
import { agentTokenRouter } from "./routes/agentToken.js";
import { tasksRouter } from "./routes/tasks.js";
import { delegationsRouter } from "./routes/delegations.js";
import { authorityRouter } from "./routes/authority.js";
import { credentialsRouter } from "./routes/credentials.js";
import { actionsRouter } from "./routes/actions.js";
import { eventsRouter } from "./routes/events.js";
import { demoRouter } from "./routes/demo.js";
import { factoryStateRouter } from "./routes/factoryState.js";
import { factoryRecordsRouter } from "./routes/factoryRecords.js";
import { dagRouter } from "./routes/dag.js";
import "./orchestrator/fixed-chain-engine.js"; // side-effecting: registers itself with orchestrator/index.js
import "./orchestrator/dag-engine.js"; // side-effecting: registers itself with orchestrator/index.js
import { startWatchdog } from "./services/watchdog.js";
import * as audit from "./audit.js";
import * as state from "./state.js";

validateConfigOnBoot();
startTracing();

const app = express();
app.use(express.json());
app.use(requestLogger);

// The dashboard is the only web page that may read or drive this API. Its
// session cookie is valid for every port on localhost, so a page served by
// anything else on this machine must be refused here: CORS stops it reading,
// the 403 stops a request the browser would send without asking first.
const UI_ORIGIN = new URL(config.oidc.baseUrl).origin;
app.use((req, res, next) => {
  const { origin } = req.headers;
  res.setHeader("Vary", "Origin");
  if (origin === UI_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", UI_ORIGIN);
    res.setHeader(
      "Access-Control-Allow-Methods",
      "GET, POST, PUT, DELETE, PATCH, OPTIONS",
    );
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, Cookie",
    );
    res.setHeader("Access-Control-Allow-Credentials", "true");
  } else if (origin && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    return res.status(403).json({ error: "origin not allowed" });
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Auth router (OIDC Login / Callback / Me / Logout)
app.use("/api/v1/auth", authRouter);

// Domain and API routes
app.use("/api", healthRouter);
app.use("/api/v1", agentTokenRouter);
app.use("/api", tasksRouter);
app.use("/api", delegationsRouter);
app.use("/api", authorityRouter);
app.use("/api", credentialsRouter);
app.use("/api/actions", actionsRouter);
app.use("/tools", actionsRouter); // alias, per prompts/api/01_01_factory_schema_and_tools.md
app.use("/api", eventsRouter);
app.use("/api", demoRouter);
app.use("/api", factoryStateRouter);
app.use("/api", factoryRecordsRouter);
app.use("/api", dagRouter);

app.use(errorHandler);

async function main() {
  await loadSecretsFromVault(config);
  console.log("[factory-api] static secrets loaded from Vault KV");

  await initDbPool();
  console.log("[factory-api] database pool ready (factory-backend-role)");

  const existingRun = await audit.getActiveRun();
  if (existingRun) {
    // Wave 2: Startup discovers an active run from previous container lifecycle —
    // clean up any abandoned Vault leases before resuming
    console.log(
      `[factory-api] recovered active run ${existingRun.run_id}, cleaning up abandoned leases...`,
    );
    await cleanupRunCredentials(existingRun.run_id, "startup_recovery");
    state.setCurrentRunId(existingRun.run_id);
    state.setProfile(existingRun.profile);
    state.setWorkflowMode(existingRun.workflow_mode);
    state.setFaultInjectionMode(existingRun.fault_injection_mode);
  } else {
    const runId = await audit.startRun(
      state.getProfile(),
      state.getWorkflowMode(),
      state.getFaultInjectionMode(),
    );
    state.setCurrentRunId(runId);
  }

  startWatchdog();

  app.listen(config.port, () => {
    console.log(
      `[factory-api] listening on :${config.port}, profile=${state.getProfile()}, authEnabled=${config.auth.enabled}`,
    );
  });
}

main().catch((err) => {
  console.error("[factory-api] fatal startup error:", err);
  process.exit(1);
});
