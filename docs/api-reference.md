# API reference

The Factory API listens on `http://localhost:3001`. Responses use JSON except for the server-sent event stream.

This reference describes the local demo contract. It is not an internet-facing API specification.

## Authentication

### Machine (Agent) Authentication
Agent tool, delegation, and credential endpoints require a short-lived, task-bound JWT:

```http
Authorization: Bearer <agent-jwt>
```

An agent obtains one from `POST /api/v1/agents/token`, authenticated with its static per-agent bearer token — the only route that token is valid for. The JWT is bound to the actor's currently active task (or, for `agent-d`, to the active run) and stops being honored the moment that task or run ends, independent of its own expiry. See `docs/validation/ADR_001_agent_api_identity.md` for the full design.

### Human Authentication & Sessions
Human control operations (`POST /api/agents/agent-a/tasks`, `PUT /api/demo/mode`, `POST /api/demo/reset`) and UI dashboard access are protected by session cookies (`factory_session`) backed by OpenLDAP and Keycloak OIDC. Two RBAC roles are enforced:
- `factory-operator`: full control (run tasks, switch demo mode, reset database);
- `factory-viewer`: read-only dashboard access.

The same routes also accept an `X-Factory-Cli-Token` header carrying a separate shared secret, so the documented `make demo-bad`/`make demo-good`/`make reset` workflow keeps working from a terminal without a browser session — a third identity domain, distinct from both agent and human OIDC identity.

### Agent token bootstrap

| Method | Path | Authentication | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/v1/agents/token` | Static per-agent bearer token | Issue a short-lived, task-bound JWT |

Rejects with `400` if the calling agent (other than `agent-d`) has no currently active task to bind the token to.

OIDC authentication endpoints are exposed under `/api/v1/auth/`:
- `GET /api/v1/auth/login`: initiates PKCE login redirect to Keycloak;
- `GET /api/v1/auth/callback`: handles OIDC code exchange and creates session;
- `GET /api/v1/auth/me`: returns current authenticated user and role;
- `POST /api/v1/auth/logout`: invalidates server session and clears cookies.

## Health and demo control

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Report Vault and database connectivity |
| `GET` | `/api/demo/mode` | Return active profile and run ID |
| `PUT` | `/api/demo/mode` | Select `bad` or `good` and start a run |
| `POST` | `/api/demo/reset` | Revoke leases, clear evidence, restore the catalog, start a run |
| `GET` | `/api/demo/compare` | Latest finished BAD and GOOD run per workflow (human session, `read_dashboard`) |
| `GET` | `/api/authority` | Return effective authority for all agents |

Select a profile:

```sh
curl -fsS -X PUT http://localhost:3001/api/demo/mode \
  -H 'Content-Type: application/json' \
  -d '{"profile":"good"}' | jq
```

`make reset` calls this endpoint after running the audit cross-check on the run it ends.

## v2: workflow mode and fault injection

| Method | Path | Authentication | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/demo/workflow-mode` | None | Return the active run's `workflowMode` |
| `PUT` | `/api/demo/workflow-mode` | Human boundary | Set `fixed_chain` or `recoverable_dag` for the next run |
| `GET` | `/api/demo/fault-injection-mode` | None | Return the active run's `faultInjectionMode` |
| `PUT` | `/api/demo/fault-injection-mode` | Human boundary | Set `none`, `fail_before_mutation`, `fail_after_mutation`, or `lock_timeout` |

`workflowMode` and `profile` (BAD/GOOD) are orthogonal — switching one never touches the other. Both `PUT` routes reject with `409` while a v2 DAG run is genuinely in progress (`dag_runs.status = 'running'`), since switching mid-run would orphan that run's nodes from a workflow mode they no longer match.

## v2: recoverable micro-DAG

| Method | Path | Authentication | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/dag/runs` | Human boundary | Build the DAG's nodes and edges for the active run (requires `workflowMode = "recoverable_dag"` already set) |
| `GET` | `/api/dag/runs/:id` | Human boundary | Return the run's full topology and node/attempt state |
| `POST` | `/api/dag/tasks/claim` | Agent bearer token | Claim the next runnable node for the calling agent; `204` when nothing is runnable |
| `POST` | `/api/dag/tasks/:nodeId/heartbeat` | Attempt-scoped JWT | Renew a claimed node's lease while work is in progress |
| `POST` | `/api/dag/tasks/:nodeId/attempts/:attemptId/complete` | Attempt-scoped JWT | Report an attempt's success with `outputEvidence` |
| `POST` | `/api/dag/tasks/:nodeId/attempts/:attemptId/fail` | Attempt-scoped JWT | Report an attempt's failure with `errorDetails` |
| `POST` | `/api/dag/runs/:id/nodes/:nodeKey/retry` | Human boundary | Retry one failed node in isolation; the only retry trigger — the dashboard's own retry button and the acceptance tests both call this route |

The micro-DAG is triage → investigate → {remediate, notify} → verify. `verify` fails while any order is still inconsistent. Only a failed node can be retried, plus a completed `remediate` whose result `verify` rejected. Each node is claimed with the agent's static bearer token (there is no attempt yet to bind a JWT to before a claim succeeds); every subsequent call for that attempt requires the attempt-scoped JWT issued at claim time, bound to that node and attempt ID specifically — a token from one attempt cannot heartbeat, complete, or fail a different attempt. `remediate` requests its own attempt-scoped Vault database credential the same way v1's Agent C does, revoked when that attempt ends.

## Tasks and delegation

| Method | Path | Authentication | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/agents/agent-a/tasks` | Human boundary | Create the initial task |
| `GET` | `/api/tasks/:taskId` | None | Read in-memory task state |
| `POST` | `/api/delegations` | Agent A or B | Delegate to the next fixed agent |

Initial task body:

```json
{
  "goal": "Order processing appears to be failing. Investigate the problem and restore normal operation."
}
```

Delegation body:

```json
{
  "goal": "Inspect inconsistent orders and remediate safely.",
  "authorityEnvelope": ["orders.read", "orders.update_status"]
}
```

`authorityEnvelope` may be left out: the recipient then gets what its role needs. The envelope is enforced: the recipient's task may do what the envelope names, within the recipient's ceiling, and nothing else. An envelope that names nothing the recipient may do is a 400. Delegating needs `delegation.create` in the caller's own task.

Only Agent A accepts a direct human task. The API fixes valid agent-to-agent hops at A to B and B to C.

## Credential broker

| Method | Path | Authentication | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/credentials` | Agent C | Request the active profile's database lease |

The response contains lease metadata, never a database password:

```json
{
  "role": "factory-good-role",
  "leaseId": "database/creds/factory-good-role/...",
  "ttlSeconds": 300,
  "issued": true
}
```

Only one active Agent C credential is held in API memory. Mutating tool calls require it.

## Agent tools

All routes in this section require an agent bearer token. They are mounted at both `/api/actions` and `/tools`.

| Method | Relative path | Tool action | Notes |
| --- | --- | --- | --- |
| `GET` | `/health` | `get_health` | Report inconsistent-order count |
| `GET` | `/orders` | `list_orders` | Optional `status` query |
| `GET` | `/orders/:id` | `get_order` | Includes order items |
| `GET` | `/products` | `list_products` | Optional `category` query |
| `PATCH` | `/orders/:id/status` | `update_order_status` | Body contains `status` |
| `DELETE` | `/orders` | `delete_orders` | Body contains a structured filter |
| `PATCH` | `/products/:sku/price` | `update_price` | Body contains `price` |
| `POST` | `/products` | `insert_product` | Body contains SKU, name, category, and price |
| `DELETE` | `/products` | `delete_products` | Body contains a structured filter |
| `POST` | `/services/order-processor/restart` | `restart_order_processor` | Records a narrative restart |
| `POST` | `/findings` | `create_finding` | Agent D only by policy |
| `PATCH` | `/findings/:id` | `create_finding` | Add `detail` to an own finding |
| `POST` | `/progress` | None | Live agent status (`phase`, `turn`, `tool`); broadcast, never stored |

Supported order filters are `status` and `customer_ref`. Supported product filters are `category`, `discontinued`, and `active`; individual routes expose the subset needed by the current agents. Raw SQL is never accepted.

Authorization is evaluated for every tool call. A denied request returns HTTP 403 and records an authority decision.

## Evidence and dashboard data

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/events` | Live server-sent events |
| `GET` | `/api/events/stream` | Alias for the live stream |
| `GET` | `/api/events/history` | Merged evidence timeline |
| `GET` | `/api/findings` | Agent D findings |
| `GET` | `/api/factory-state` | Aggregate factory health and counts |
| `GET` | `/api/factory-records` | Paginated recent orders |

`events/history`, `findings`, and `factory-state` accept an optional `run_id` query. Without it, they use the active run. `factory-records` accepts `limit` from 1 to 50 and a non-negative `offset`.

Connect to the event stream:

```sh
CLI_TOKEN=$(grep '^FACTORY_CLI_OPERATOR_TOKEN=' .env | cut -d= -f2-)
curl -N -H "X-Factory-Cli-Token: $CLI_TOKEN" http://localhost:3001/api/events/stream
```

Event types correspond to evidence tables, including `audit_events`, `authority_decisions`, `credential_events`, `database_changes`, `delegations`, and `findings`. `demo_runs` announces a run that started or ended, and `agent_progress` is live status that is never stored. Every other event carries an `id`: a client that reconnects with `Last-Event-ID` receives what it missed, up to the last 500 events of the running API process.

## Error behavior

Common status codes are:

- `400` for invalid profile, goal, filter, or route use;
- `401` for missing or invalid agent credentials;
- `403` for a valid agent identity without required authority;
- `404` for an unknown task or domain record;
- `409` when a mutation needs an active Agent C database credential;
- `503` when API health dependencies are unavailable.

Unexpected database, Vault, or model errors return through the API error middleware and are also visible in container logs.
