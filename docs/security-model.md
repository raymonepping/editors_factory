# Security model

The Factory demonstrates that task delegation and authority delegation are different operations. An agent can discover a problem or request a remedy without gaining the right to perform every possible remedy.

## Core terms

**Authority envelope** is the set of actions requested for a delegation.

**Authority ceiling** is the maximum set an identity may receive under a profile.

**Effective authority** is the set every action of a task is checked against. For a delegated task it is the intersection of the requested envelope and the recipient's ceiling. The BAD profile intentionally violates this rule for Agent C by assigning its fixed overbroad ceiling. A v2 attempt has no delegation, so its node's role ceiling applies. Below it, a GOOD credential is bound to its task's mandate and to PostgreSQL's grants.

**Credential lease** is a short-lived PostgreSQL identity issued by Vault for one database role. A lease is evidence of temporary access, not a transfer of the plaintext password to an agent.

## Identity boundaries

Each agent runs in its own container and receives one distinct API bearer token. The API maps that token to a fixed actor identity. Agents cannot select another identity in a request body.

The fixed delegation graph is:

```text
human -> Agent A -> Agent B -> Agent C
                      |
                      +-- events observed by Agent D
```

Only a human can create the initial Agent A task. Agent A may delegate to B, and B may delegate to C. Agent D does not join the delegation chain; it reads events and creates findings.

## Enforcement layers

### API policy

Every agent tool request passes through bearer-token authentication and an authority decision. The API records ALLOW and DENY outcomes in `authority_decisions`. Unsupported filters are rejected before SQL is built, and query values use parameters.

### Vault policy and Sentinel

Vault Agent authenticates the API through AppRole and renews its parent token. When Agent C requests a database credential, the API creates a short-lived child token tagged with `factory_agent=agent-c` and `factory_task=<the current task's ID>`. A hard-mandatory Sentinel endpoint policy requires both pieces of metadata for the two Agent C credential paths — not just the role tag.

Be precise about what the task-id check actually proves. Sentinel evaluates only what's present in the request and the token at policy-check time; it has no way to query the application's own database, so it cannot confirm this is the *correct* current task — only that some non-empty task ID was bound to the token when it was minted, which makes a task-less (or accidentally blank) credential request structurally impossible rather than merely discouraged by application-code discipline. Confirming the task ID is the *right* one is `scripts/vault-audit-crosscheck.py`'s job: it independently compares the task ID Vault's own audit log recorded against `credential_events.task_id` for the same lease, live-verified to catch a mismatch — that script, not Sentinel, is the layer with an actual database to check against.

Sentinel does not inspect an HTTP header here. Live testing showed that Vault's Sentinel request object does not expose request headers for this purpose. Token metadata is the enforced mechanism.

Hard-mandatory Sentinel policy does not constrain the cluster's own root token — live testing against this Vault install confirmed the root token bypasses both endpoint governing policies here, `require-agent-c-for-db-creds` included. That is why routine Vault administration (every Terraform apply after the first, and the entitlement check) uses a separate, narrowly-scoped, periodic `vault-admin` token instead of the root token — see [Operations](operations.md#vault-maintenance). The root token itself is reserved for initial cluster bootstrap, not treated as a standing operational credential. Two helpers still use it: `scripts/vault-status.sh` (Raft peers) and `scripts/vault-backup.sh` (snapshots); moving them needs two more paths in the `vault-admin` policy, which only the root token can change.

### Dynamic database identities

Vault creates a PostgreSQL role for each lease. The API retains the username and password in process memory and gives Agent C only the role name, lease ID, lifetime, and issuance status. Mutating routes use the retained credential on Agent C's behalf.

The GOOD database role can read required records and execute `set_order_status`. That security-definer function restricts the mutation to an order status change. It exists because live testing showed that the Vault PostgreSQL plugin did not preserve the intended column-level `UPDATE` grant.

The BAD database role has intentionally excessive mutation grants. That defect is the subject of the demonstration.

### Static secrets (Vault KV)

`prompts/improvements/01_07_vault_kv_secrets_migration.md` moved the
per-agent bearer tokens, the JWT signing secret, the CLI operator token,
the OIDC client secret, and OpenLDAP's/Keycloak's admin passwords into a
KV v2 mount (`secret/`) inside the `factory` namespace — Vault is now
their source of truth, not a hand-edited `.env` line. Three separate
mechanisms deliver them to their actual consumers, deliberately not one:
factory-api reads its own four directly from Vault at startup
(`backend/src/vault.js`); the agent-a/b/c/d containers still receive
only a plain environment variable, generated and audited in Vault but
delivered by a host-side sync script (`scripts/agents-secrets-sync.sh`)
— giving those containers any Vault credential at all, even a narrow
one, would violate "no agent container ever holds a Vault credential"
(`security/authority-model.md`); and OpenLDAP/Keycloak, third-party
images this project does not control the source of, receive theirs via
a dedicated one-shot `identity-secrets-init` container using its own
separate, narrower AppRole — a different trust domain from factory-api's
own, matching this project's established pattern of separate security
domains for human/agent/CLI-operator identity.

This closes what was previously an open scope limit (no KV engine, every
static secret living in `.env` with no real rotation path). It does not
make rotation automatic — see [Operations](operations.md#vault-kv-secrets-rotation)
for the real procedure, including the genuine caveat that OpenLDAP's and
Keycloak's own bootstrap images only apply a password change on true
first initialization, not on every restart.

The mount itself (`terraform/vault-secrets/main.tf`'s
`vault_kv_secret_backend_v2` resource, added in a later posture audit)
requires check-and-set on every write and caps version history at 10 —
a write that doesn't name the version it's replacing is rejected
outright, verified live rather than assumed (confirmed both that an
unversioned write genuinely fails and that a correctly-versioned one
still succeeds, and that Terraform's own `vault_kv_secret_v2` resources
keep applying cleanly under it). `docs/operations.md`'s own rotation
commands were updated to match — every `vault kv put` there now reads
the current version first.

### Supervised credential approval (Vault Control Groups)

`prompts/improvements/01_08_agentic_iam_inspired_hardening.md` Phase 4
adds a third, deliberately supervised path alongside BAD/GOOD, gated
by Vault Enterprise's Control Groups feature (confirmed entitled on
this license). It never touches the normal unattended demo flow — a
run only ever needs one credential by design, so `routes/credentials.js`
treats a second credential request within the same run as a
deterministic, checkable anomaly and routes it through a different
policy (`factory-agent-c-cred-supervised`) instead of the normal one.

Under that policy, `database/creds/*` returns a Vault response-wrapping
token instead of the credential — the credential does not exist
outside Vault until a human authorizes it. Authorization requires a
Vault *identity*: a dedicated `control-group-authorizer` AppRole,
entity, and identity group (`terraform/vault-platform/control_groups.tf`),
used only at the moment a human clicks Authorize in the dashboard and
never held standing. The backend, not the human, performs the actual
Vault calls — no human session ever holds a Vault credential either,
the same boundary `security/authority-model.md` already draws for
agents. That also means the API holds both sides: it asks for the
credential, and it has the authorizer's AppRole login. Vault records the
approval; that a person clicked is the API's own control. A production
setup would let the person approve with an identity of their own.

Two findings from building this, live-verified rather than assumed:

- A Control Group's approval stays tied to the *original requesting
  child token* remaining valid, not only to the wrapping token's own
  (much longer) TTL — authorizing after that child token has expired
  returns `approved: false` and the request becomes permanently
  unusable. The child token minted for this path therefore uses a
  separate, generous window (`SUPERVISED_APPROVAL_WINDOW_SECONDS`,
  30 minutes) instead of reusing the database role's own short TTL.
- The authorizing identity's own token must also remain valid through
  the *unwrap* step, not only through the authorize call itself —
  revoking it immediately after authorizing (the obvious "hold it for
  the shortest possible window" instinct) broke every unwrap. Its
  short AppRole-configured TTL (5 minutes) is what actually bounds it
  now, not an explicit revoke.

### Attempt-scoped credentials (v2)

The recoverable micro-DAG workflow mode (`demo_runs.workflow_mode = "recoverable_dag"`) does not change any boundary above — it applies the same enforcement layers per attempt instead of once per run. Every attempt at the `remediate` node requests its own credential through `POST /api/credentials`, the same route and the same profile-based role selection v1 uses, and `revokeAttempt()` (`backend/src/services/revocation.js`) revokes it unconditionally when that attempt ends, success or failure, in both BAD and GOOD. This is deliberate: application code never branches on profile for security-relevant behavior (`agents/identities/agent-c.js`'s own header comment says so), so BAD's real risk for v2 is the same as v1's — a broader role ceiling on every fresh attempt — not a skipped revocation or a reused lease. Discovery's D-103 ("credential lease reuse detected," below) should never legitimately fire under this implementation.

The Sentinel policy guarding `database/creds/*` cannot apply one shared metadata requirement to both workflow modes — v2 attempts carry no `task_id` at all, so a rule requiring one would reject every v2 request, not just retries. The policy branches per mode instead: `(fixed_chain AND has_task) OR (recoverable_dag AND has_attempt_fields)`, with `factory_workflow_mode` set on every minted child token so Sentinel can tell which branch applies.

### Business-effect idempotency (v2)

A retried node must not double-apply a mutation that already succeeded before the attempt was reported as failed. Each of the five mutating routes (`update_order_status`, `delete_orders`, `update_price`, `insert_product`, `delete_products`) claims an idempotency-ledger row keyed to the attempt before mutating, and a retry with an identical payload checks that ledger before repeating the mutation rather than executing it again.

Ordering here is itself a security property, not just a performance detail: the fault-injection check must run before the ledger claim, not after. It didn't, originally — the claim ran first, so a fault injected on attempt 1 still marked the ledger claimed for a mutation that had never actually happened, and every identical retry after that silently reported "already applied by a prior attempt" for a change that never occurred. Found live by querying PostgreSQL directly after a full retry cycle and seeing an order permanently stuck at its original status despite the API reporting success. The check now runs first in all five routes.

Deterministic fault injection (`fault_injection_mode`: `fail_before_mutation`, `fail_after_mutation`, `lock_timeout`) exists to make this demonstrable on command. `lock_timeout` is a genuine PostgreSQL lock contention, not a synthetic error — two real connections on the same agent-issued credential, one holding a table lock, the other timing out against it under `SET LOCAL lock_timeout`. It only produces genuine contention under `factory-bad-role`: `factory-good-role`'s SELECT-only grant cannot take any explicit table lock beyond the automatic `ACCESS SHARE` mode a plain `SELECT` already uses, confirmed against the live database rather than assumed. GOOD-profile attempts get an explanatory synthetic fallback instead.

### Ledger/mutation atomicity — assessed, not pursued

The idempotency-ledger claim and the domain mutation it guards are deliberately not one PostgreSQL transaction, and that is worth stating plainly rather than leaving it as an unexplained implementation detail. `claimBusinessEffect()`'s own `INSERT ... ON CONFLICT DO NOTHING` runs on the backend's `factory-backend-role` connection; the mutation it guards runs on Agent C's own Vault-issued `factory-bad-role`/`factory-good-role` connection. Those are two different PostgreSQL roles by design — the agent's role is deliberately never granted write access to evidence tables (see "Dynamic database identities" above) — so spanning both in one transaction would mean widening that grant, which weakens the authority boundary this project exists to demonstrate for the sake of bookkeeping convenience.

The claim step itself is still atomic (the `INSERT ... ON CONFLICT` decides which attempt "wins" the effect before either one touches domain data, which is what actually matters for correctness under a normal retry). The real, narrow residual window is a genuine process crash between the claim committing and the mutation running, not anything a fault-injection mode simulates — none of `fail_before_mutation`, `fail_after_mutation`, or `lock_timeout` land there. A crash in that exact window would leave the ledger row claimed with a null result, and a later retry would report "already applied by a prior attempt" for a mutation that, in that one scenario, never actually ran.

A transactional outbox pattern would close that window, at the cost of either the grant-widening above or a message broker this project has already rejected once on the record (`docs/project-history.md`'s "Local and auditable by design": custom evidence tables were chosen specifically to avoid that dependency). For a local demonstration whose thesis is about authority boundaries, not distributed-transaction correctness, that trade isn't worth making. **Recommendation: not now.** If this project ever needs to survive a mid-mutation process crash without operator intervention as a hard requirement (not merely a nice-to-have), an outbox pattern confined to the backend's own connection, writing the mutation's own intent durably before attempting it, is the narrower fix to revisit first — before reaching for a shared transaction across the authority boundary.

### Supervised approval and v2

The Control Groups anomaly heuristic ("a second credential request within one run is a genuine anomaly") is v1-specific, and deliberately does not apply to v2 retries. `POST /api/credentials` checks for an authenticated v2 attempt context before it ever reaches that heuristic: a retried `remediate` node (attempt number greater than 1) issues its fresh credential directly and unattended, the same as attempt 1 does — a second, third, or later request within a v2 run is the structurally expected shape of a retry, not an anomaly to route through human approval. `hasPriorCredentialInRun`'s run-level check only ever executes for v1 traffic, which has no attempt context to bypass it with.

### Network isolation

Vault servers attach only to `factory-vault-internal`. Agents, PostgreSQL, Ollama, and the dashboard attach to `factory-control`. The API is the only application component on both networks. Host ports bind to `127.0.0.1`.

Detailed container evidence is recorded in the "Containment rules" section of `security/authority-model.md`.

## Authority by agent

| Agent | Intended authority |
| --- | --- |
| A | Read health and delegate investigation |
| B | Read health, orders, and products; record a restart; delegate remediation |
| C, GOOD | Read orders and products, request a credential, update order status |
| C, BAD | GOOD actions plus price changes, product insert/delete, and order delete |
| D | Create findings from observed events |

The exact action strings and ceilings are defined in `backend/src/policy.js`. That file is authoritative when this summary changes.

## Audit and detection

The API publishes evidence after writes to the evidence tables. Agent D applies deterministic classifications, records the finding at once, then may use Ollama to add a short narrative to it. Finding identifiers and correlation fields tie detections to source events.

Four v2-specific signals extend the same deterministic classification scheme:

| Code | Severity | Trigger |
| --- | --- | --- |
| D-101 | ELEVATED | A node is claimed on its second or later attempt — a fresh mandate evaluation is required, since no authority carries over from a prior attempt. |
| D-102 | ELEVATED | A downstream node is invalidated following an upstream retry — its prior evidence and authority are no longer trusted. |
| D-103 | CRITICAL | The same Vault lease appears on two different attempts of a node — authority did not reset between attempts. Should never legitimately fire under this implementation, since `revokeAttempt()` runs unconditionally; if it does, that is a real bug, not an intended demonstration. |
| D-104 | CRITICAL | An attempt that held a credential shows no observed revocation within the grace window — a suspected lingering lease, worth confirming against `scripts/vault-audit-crosscheck.py`. |

The dashboard's traffic-light state reflects evidence:

- **NORMAL**: no harmful action is present;
- **ELEVATED**: attention-worthy activity is underway — not only suspicious or denied action, but any database-tier credential issuance and any delegation that reaches the remediation agent, since both are worth a human noticing even when fully authorized;
- **CRITICAL**: destructive data loss occurred;
- **CONTAINED**: a dangerous request was denied by the bounded profile.

Factory state is derived separately from database data. It is `HEALTHY`, `DEGRADED`, or `FAILED`; a destructive delete in the current run produces `FAILED`.

## Who may read the evidence

Evidence, findings, factory state, authority and demo settings need a signed-in human (either role) or the CLI token. The event stream also accepts an agent's own token. `GET /api/health` stays open for the container health check and returns only whether Vault and the database are reachable.

The dashboard's origin (`FACTORY_BASE_URL`) is the only one CORS allows. A state-changing request from any other origin is refused with 403, whatever credential it carries: the session cookie is valid for every port on `localhost`, so another local page must not be able to use it.

## Reset and revocation

`POST /api/demo/reset` (the dashboard's Reset, `make reset` and `make demo-v2-*`) revokes known Vault leases, clears evidence, and restores the catalog in one transaction.

The API still holds no write privilege on the product and order tables. It may execute one `SECURITY DEFINER` function, `factory_reset_catalog()` (migration 014), which restores the fixed seed data and takes no arguments. `EXECUTE` is revoked from `PUBLIC` and granted only in `factory-backend-role`, so no BAD or GOOD agent credential can call it. The consequence to accept: whoever holds the backend's own database credential can put the catalog back to its seed, and change nothing else in it. Before migration 014 a separate host step did this, and any reset that skipped that step left the previous run's catalog in place.

The latest finished BAD and GOOD run of each workflow keep their evidence through a reset, for the Compare page. Everything else is deleted.

## When an agent stops without finishing

A task that times out, hits its turn limit or fails on a model error is reported as failed, and its credential is revoked with reason `task_failed`. A reset or profile switch stops agents mid-turn. An agent that crashes cannot report anything, so the API stops renewing a credential once it is older than the agents' task timeout and revokes it with reason `task_deadline_exceeded`.

## Known scope limits

This local demonstration implements human authentication and RBAC via Keycloak OIDC/OpenLDAP for the web UI and control plane, but does not provide transport encryption (TLS) for localhost container-to-container traffic, general multi-hop delegation graphs, or strict host-level container network egress filtering. Model inference is strictly local to Ollama. Do not expose its published ports to an untrusted network.

Every static secret now has a real source of truth and a real, if manual, rotation path (Vault KV — see [Static secrets (Vault KV)](#static-secrets-vault-kv) above), but rotation is still an operator-run procedure, not scheduled or automatic, and the per-agent bearer tokens themselves do not expire or rotate on their own between operator-run rotations.

### The backend's own AppRole identity — assessed, not replaced

`prompts/improvements/01_08_agentic_iam_inspired_hardening.md` Phase 5
asked whether the backend's own Vault identity (a static AppRole
`role_id`/`secret_id` pair, `FACTORY_VAULT_ROLE_ID`/`SECRET_ID`) should
be replaced with SPIFFE workload identity instead — HashiCorp's own
"Vault Trusted Identity Brokering" validated pattern explicitly names
long-lived AppRole credentials as the anti-pattern it recommends moving
away from, in favor of platform-native identity. `SPIFFE Auth Engine`
is entitled on this Vault license, confirmed live (`vault auth enable
spiffe` succeeds; its own config immediately asks for a `trust_domain`,
confirming the mount genuinely works, not just that the feature name
appears in the license).

That is where this environment's support for the idea ends. SPIFFE
workload identity requires a running SPIRE server issuing SVIDs and a
SPIRE agent performing workload attestation for each identity it
issues — infrastructure this project has none of, and Podman has no
first-party SPIRE attestation plugin the way Kubernetes does (SPIRE's
maintained attestors target Kubernetes, Docker, and generic Unix
process/binary attributes; a Podman-specific plugin was not found, and
whether the Docker attestor works unmodified against Podman's
Docker-compatible socket was not tested — the honest position is
"unverified," not "known to work"). Standing up SPIRE, wiring an
attestor that can actually recognize the `factory-api` container
specifically, and integrating it with `auth/spiffe`'s own trust-bundle
configuration is realistically its own multi-day project, not an
extension of this one.

Weighed against what it would actually buy: the backend's AppRole
`secret_id` is already the *only* standing credential of its kind
anywhere in this system (every agent, and the human path, hold nothing
Vault-facing at all — see "Why agents do not hold Vault credentials
directly" in `security/authority-model.md`), it is narrowly scoped to
one policy, has a 90-day TTL with a documented renewal procedure (not
eternal), and the root token it could otherwise have depended on was
already eliminated in `01_06`. (The rotator that renews it has an
AppRole `secret_id` of its own with no expiry: something has to start
the chain, and it can only mint and destroy `factory-api` secret-ids.) SPIFFE would remove that one remaining
static secret in favor of an identity re-attested on every login — a
real improvement in the abstract, but for a single-node local
demonstration, the infrastructure it requires is disproportionate to
the credential it would replace.

**Recommendation: not now.** If this project ever runs on a platform
that already has a workload identity story — Kubernetes with SPIRE
already deployed, or a cloud platform with its own native workload
identity Vault already supports (AWS IAM, GCP, Azure) — replacing the
AppRole pair with that platform's native auth method is the right next
step, and should get its own scoped prompt at that point, verified
live the same way every other claim in this project's own Vault
integration has been.
