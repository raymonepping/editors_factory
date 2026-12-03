# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `make upgrade`: pulls the latest version from GitHub (fast-forward only), lists the new commits, then runs `make up`, `make update` and `make status`. It changes nothing when tracked files were edited or nothing is new.
- `docs/performance.md`: five timed GOOD runs per configuration. `qwen3.5:9b` on the Mac: median 60.2 s. The same model in the container: 132.1 s. `qwen3:4b-instruct` in the container: 73.7 s, one run ended early.

### Changed

- `make infra-migrate` (and so `make update` and `make upgrade`) applies only new or edited migrations, and prints one line when there are none. Applied files are recorded with their checksum in `factory_meta.migrations`, a schema the demo's database roles cannot reach. Postgres notices are no longer shown; errors still are, and stop the run.

### Fixed

- `README.md` lists `make upgrade`, and says the licence comes from `VAULT_LICENSE` in `.env`, not from licence files.
- `make up` prepared Vault's TLS twice, and warned "No resource found to remove" for an Ollama container that never existed when Ollama runs on the Mac.
- The volume restore in `docs/troubleshooting.md` created volumes without Compose's labels, so every later `make up` warned that each one "was not created by Docker Compose". It now sets them.

## [1.0.0] - 2026-12-02

The first release: a local Vault Enterprise demo of delegated authority across four AI agents, with a BAD and a GOOD profile, a recoverable micro-DAG, and a dashboard that shows what each run did. Start with `START-HERE.md`.

### Security

- The evidence, state, authority and demo-setting reads needed no login, any origin was allowed to read them with the user's session, and `/api/health` named the database login and lease. They now need a session or the CLI token, CORS allows only the dashboard, other origins cannot send commands, and health returns only its status.
- A second, different mutation inside one v2 attempt was answered from the first one's cache: 200, never executed, never authorized, absent from the evidence. The attempt idempotency key now includes the call itself.
- The delegated authority envelope was recorded but never enforced: every action was checked against the agent's role ceiling only, although the docs said otherwise. It now bounds every action of the delegated task, including delegating onward, and an agent hands over what the next one needs instead of a copy of its own rights.
- The agents' database logins reached every table: BAD could rewrite the evidence and read login sessions, GOOD could read them. Both now reach the business tables only. Run `make infra-migrate` and `make infra-configure-vault`.
- `set_order_status` looked in the caller's temporary tables first, so a GOOD login with direct SQL could supply its own mandate.
- After sign-in, `//host` and `/\host` were accepted as the page to return to.
- Approving a withheld credential left the one it replaced alive, and still issued one when its task had ended.
- A credential was recorded as revoked without Vault confirming it: a v3 lease (other namespace), and a v2 attempt whose revocation failed.
- The dashboard's gateway forwarded the session cookie to any host named in its path, and hid the request's origin from the API's check. It serves `api/` paths only and passes the origin on.
- A v2 attempt's token could start a v1 chain through `/api/delegations`.
- An operator approving a change outside the mandate did not see the order, the new status or the reason.
- `make identity-bootstrap` printed the OIDC client secret and the demo passwords; `vault-v3-agent-registry-bootstrap.sh` sent the admin token without checking the certificate.
- Asking for a credential again inside one v2 attempt left the first one alive until it expired. It is now taken back.
- A v2 attempt's token kept working after the attempt had ended, until the token expired. The attempt must now be running.
- `verify_keycloak.sh` tested no login and held the LDAP administrator's password. It signs in as each demo user instead.
- The secret-id rotator destroyed the old secret-id without checking that the new one had been written (a full disk).
- `vault-audit-crosscheck.py --verify-revocation` compared v2 attempts only, and reported a v3 lease it had looked up in the wrong namespace as gone.
- Libraries with published advisories updated: `body-parser` in the API, Nuxt 4.7.1 and its tools in the dashboard.
- A failed read in `agents-secrets-sync.sh` wrote an empty token, and one in `vault-secrets-bootstrap.sh` replaced a secret that existed.

### Added

- Compare heads each column with the same result sentence as the Overview. `.env.example` and START-HERE now default to `qwen3.5:9b` in Ollama on the Mac; the container model is the documented fallback.
- The Overview says what a run did to the data, in one sentence in the hero ("5 orders deleted.", "5 orders quarantined, nothing deleted.", "Nothing repaired."). Each agent card lists what that agent did; a request waiting for a person shows on the Overview, on the Corrector's card and in the sidebar. Approvals and expired requests are recorded (`credential.approved`, `credential.approval_expired`), and a request ends with its task.
- `START-HERE.md`: from a clone to a running Factory, and what to do after a `git pull`. `make verify-prereqs` checks the machine, `make first-run` does the whole first-time setup, `make update` puts a new version into service, `make vault-approle-sync` writes and renews the AppRole identities in `.env`.
- `npm --prefix ui run test:ui`: 22 checks of the built dashboard against a stand-in API. `backend/test/hardening.test.js`: one check per audit finding.
- `.env.example` is in the repository (it was ignored), with the rotator's and the control-group authorizer's settings.
- `OLLAMA_ADDR` in `.env` points the agents at another Ollama, such as a native one on the Mac; `make up` then leaves the container down, checks that Ollama answers and pulls the model. `docs/operations.md` has the measured models: `qwen3.5:9b` on the GPU finished every run.
- Compare page (`/compare`, `GET /api/demo/compare`): the latest finished BAD and GOOD run side by side, from recorded evidence. Those runs now survive a reset.
- Live run state in the dashboard: elapsed time, finished/failed/stalled, and each agent's current step (`agent_progress`). The end of a run is a recorded `task.completed` or `task.failed` event.
- SSE replay: a client that reconnects with `Last-Event-ID` receives what it missed, so an agent no longer loses its task to a dropped connection.
- `factory_reset_catalog()` (migration 014): every reset path restores the catalog. `factory-backend-role` gains `EXECUTE` on it and nothing else; see `docs/security-model.md`.
- **Credential mandates** (`backend/src/mandate.js`, `migrations/013_credential_mandates.sql`): a GOOD credential may now change only the orders and status transitions its task justifies (`inconsistent -> quarantined` for the task's inconsistent orders), enforced by the backend and again by PostgreSQL (`set_order_status` checks `credential_mandates` for members of `factory_bound_corrector`). Out-of-mandate changes return `403 outside_mandate`; a human can authorize one through the existing Vault Control Group (`POST /api/credentials` with `exception`). Agent D gains D-009 (status change outside the standard remediation) and D-010 (out-of-mandate change refused). Before this, a legitimately-issued GOOD credential could set any order to any status — proven live, and answered to a reader of Part I. `make test-mandate` (11 live checks). See `security/authority-model.md` "Mandate".
- `vault-admin` Vault policy and `scripts/vault-admin-bootstrap.sh` (`prompts/improvements/01_06_vault_root_token_elimination.md`): a single, narrowly-scoped, periodic (30-day) token that replaces the cluster root token for every routine Vault operation. Homed in the root namespace, reaching into `factory` via namespace-prefixed policy paths (one token, not two), covering exactly `terraform apply` for `vault-platform` (after its first, root-required run), `vault-sentinel`, and `vault-database`, plus `scripts/vault-check-entitlement.sh`. Every path — and whether it needed `sudo` — was verified live against the running cluster rather than assumed; only mounting an auth backend did. `make vault-admin-bootstrap` mints or confirms it.

- Dashboard sidebar navigation (`prompts/frontend/01_02_dashboard_navigation_and_sidebar.md`): Overview, Records, Credentials, Timeline, and Agent D are now separate sections behind a persistent control-room sidebar, replacing one long stacked page. Overview keeps only the human request, agent chain, narrative, factory state, and effective authority; the sidebar shows a live Agent D risk dot, active-credential dot, and event count without visiting those sections.
- `docs/validation/FINAL_VALIDATION_01_03.md`: a full acceptance and evidence audit of the running system against `prompts/improvements/01_03_validation.md`, with a `PASS WITH DEFERRED ITEMS` verdict.

### Changed

- Agents ask Ollama for 7 threads (`OLLAMA_NUM_THREAD`): its default of 12 was throttled by the container's 8-CPU limit. Measured 11 tokens/s before, 41-45 after. Ollama's prompt cache is capped at 2 GiB, because its 8 GiB default let the kernel kill the model mid-run.
- Agents cap a model turn at 600 tokens, turn thinking off, and send their own context (`OLLAMA_NUM_CTX`, 8192 tokens; a larger prompt is a 400 error, not a truncation) and keep-alive, so any Ollama works without settings.
- "The story" on Overview is folded by default and remembers being unfolded.
- Agent D records a finding before narrating it, instead of after.
- Micro-DAG page: Reset on the page, controls folded while a run is active, "Reset and start" when the current run cannot be started, and Retry is no longer a button inside a button. Viewers see disabled controls instead of failing ones.
- `make identity-up` and `make identity-bootstrap` remove the finished `factory-identity-secrets-init` container after they succeed.
- `scripts/compose.sh` uses the `docker-compose` provider instead of `podman-compose`: podman-compose turns `depends_on` into hard `--requires` links, so a finished one-shot container (`identity-secrets-init`) could never be removed while its dependents existed. Container, volume and network names are unchanged (every service sets `container_name`).
- `backend/test/v2-dag-acceptance.test.js`: the retry test mutates an order from the credential's own mandate (it used to quarantine order 1, a fulfilled order no task covers — the exact change the mandate now refuses), and the insert/delete-product suite sets the BAD profile explicitly instead of relying on ambient state.
- `docs/getting-started.md`, `docs/demo-guide.md`, `docs/architecture.md`, `docs/operations.md`, `docs/project-history.md`, and `README.md` updated to describe the Keycloak/OpenLDAP identity stack (sign-in requirement, `make identity-bootstrap`, `FACTORY_CLI_OPERATOR_TOKEN`) and the new dashboard navigation, none of which were previously documented.

### Deprecated

### Removed

- The workflow engine registry nothing called (`orchestrator/index.js`, `fixed-chain-engine.js`), and five unused scripts: `verify-stack.sh`, `vault-restore-drill.sh`, `vault-license-inspect.sh`, `vault-license-parameters.sh`, `vault-create-root-token.sh`. The pull-request image scan, which could never build.

- `ui`'s explicit top-level `vue-router` dependency (`^4.5.1`). Nuxt 4.5 bundles its own `vue-router@5.x` internally and the app itself only ever used Nuxt's auto-imported `useRoute`/`useRouter`; the redundant explicit v4 dependency was the direct cause of `npm --prefix ui run typecheck` crashing outright (see Fixed).

### Fixed

- The API, agent and dashboard images had two names: Compose built `docker.io/library/factory-…:local`, `ui-rebuild.sh` built `localhost/factory-ui:local`. With both on disk, a restart could start the older one. All three are now `localhost/factory-…:local`, whoever builds them. Proven on a Mac without any of The Factory's images: `make first-run` downloaded and built everything in 2:29, all images ARM64.
- A second copy of the repository on the same Mac, tested from a fresh pull: `make verify-prereqs` said READY while another copy's containers or Vault data were there, and `make first-run` started images built from the other copy's code. It now names the other copy, refuses Vault data whose keys are not in this folder, and always builds. START-HERE says how to start again from nothing, and that the first run is slower. `docs/troubleshooting.md` covers two copies on one Mac, and restoring the volumes from a backup (including the folder owner `podman volume import` leaves wrong).
- `make vault-secrets-bootstrap` failed on a lab whose v3 signing key was not in Terraform state. The key now lives outside Terraform (a `removed` block forgets it without deleting it): the script writes it with check-and-set when it is missing. Terraform 1.7 or newer.
- The Timeline showed every finding three times, Timeline and Discovery scrolled inside a box on their own pages, Role limits left one agent alone on a row, and Compare's dates followed the browser's locale.
- A fresh clone could not be set up: nothing created the v3 signing key, `vault-secrets-bootstrap` took the missing KV mount for a refusal, and the first KV writes met check-and-set. All three are fixed and proven on an empty cluster.
- Two license files were required that license nothing: `VAULT_LICENSE` in `.env` is the only source. `VAULT_LICENSE_ENT` and `FACTORY_VAULT_SECRET_ID`, which nothing read, are gone.
- `agents-secrets-sync.sh` worked on macOS only.
- A double click on Retry was accepted twice, and a v2 step could be handed out while an agent was working on it.
- A delete filter PostgreSQL cannot read ended the attempt as a platform failure and answered its repeat with "already applied".
- Requests in flight lost their database connection when the API renewed its own login (every 48 minutes).
- A reply with two `delegate_task` calls created two tasks; a worker went on for minutes after losing its attempt, with the retry waiting behind it.
- Discovery kept its risk level across v2 runs, so later alarms got no narration; D-005 called the five-minute BAD credential long-lived.
- The approval panel hid the API's reason, and a graph fetched before a reset could appear after it.
- Vault's status code was passed on as the API's own; it is now a 502. `make vault-status` asked vault-1 instead of the leader.
- An agent task that timed out kept running: the loop went on calling the model and its tools, its credential kept being renewed, and it could still delegate. A timeout, turn limit, model error or reset now stops the work and revokes the credential; a crashed agent's credential is revoked at the task deadline.
- GOOD runs stranded on an approval with nothing to decide: Corrector asked for an "exception" that its standard mandate already allows, and the API routed it to a human. Such a request now gets the normal credential, with no added authority; a real exception still needs a human and no longer blocks the task's own changes.
- The micro-DAG's `verify` reported success unconditionally, so a run that repaired nothing finished as completed. It now fails while orders are inconsistent, and `remediate` can then be retried on a fresh credential.
- A v2 run with `fail_after_mutation` left its first change out of the evidence, so a BAD run that deleted every inconsistent order could show no change at all. The change is now recorded before the injected failure.
- Compare's "Corrector could have" was empty for v2 runs.
- Discovery's D-104 (a credential still there after its attempt ended) was refused by the database every time, silently. It is stored now (migration 015), and its clock starts when the attempt ends instead of when its credential is issued.
- A text order id, an unknown status, a constraint or a missing grant was a 500, which ended a v2 attempt. They are 400, 409 and 403 with PostgreSQL's reason, and a refused change no longer counts as "already applied".
- Losing an idle database connection ended the API process.
- A v2 retry found the previous attempt's revoked credential and failed on it. The watchdog could mark a step failed that had just completed. The profile could be switched during a v2 run. A restart forgot the v3 credential mechanism.
- A denied action revoked the credential in v2 but not in v1. It revokes it in neither: nothing happened, and GOOD's own fallback needs the credential.
- A model reply cut off at its token limit counted as the agent's conclusion, so a run could end with nothing done. The model is asked to continue, and a step whose reply stays cut off has failed.
- A model-written handover list could leave the next agent without what it needs. The backend fills it in.
- BAD changing an order that does not exist answered 200 and recorded a change.
- `make down` did nothing on a Mac without `tac` and hid every failure. `make check` named the wrong Compose provider.
- Calls to Vault and from the agents to the API had no time limit; an unconfirmed v2 revocation was not retried; a database connection lost outside the pool still ended the API.
- A delete that matched nothing, or a price for an unknown product, was recorded as a change and raised a critical finding.
- A run whose Assistant or Investigator stopped without handing over was "Finished"; it is "Ended early".
- Terraform received passwords and tokens as command-line arguments.
- Discovery kept asking the model to narrate findings of runs that were already reset.
- The key countdown ignored renewals and the server's clock and called an expired key active; findings without a listed code showed as "Elevated"; a closed attempt panel still took the keyboard.
- A panel that is folded by default stayed folded after a reload while its button said it was open.
- `make status` listed no containers since the move to docker-compose.
- The browser tab kept the old gold icon: the icon URL is versioned now.
- A reset from the dashboard or `make demo-v2-*` left the catalog as the previous run had changed it.
- Run re-enabled while a run was in progress, failures on Overview were invisible, and Overview said "No run yet" after a v2 run.

- `vault-agent` heals a silently dead token on its own: its entrypoint runs a watchdog that restarts the agent after 3 consecutive rejections of its token by Vault (outages are not counted). Proven live: 64 s from a revoked token to `vault ok, db ok`, no recreate (CLAUDE.md gotcha #9).
- `vault-rotator` now decides on Vault's own answer: it looks up the current secret-id and rotates when it is invalid or below 1/3 of its real lifetime (it used to rotate at a fixed 60 days, which could never catch the 7-day cap), issues exactly one secret-id per rotation (it used to issue two, leaving a valid orphan each time), destroys the replaced one, and warns if Vault issues a shorter life than the role declares. `make vault-up` starts it; `approle-rotator` policy gained `secret-id/lookup` and `secret-id-accessor/destroy`.
- Demo reset no longer fails intermittently with `violates foreign key constraint … run_id_fkey`: REPEATABLE READ did not stop agent-d's concurrent inserts (FK checks see committed rows, not the snapshot); the reset now locks the evidence tables in EXCLUSIVE mode.
- AppRole secret-ids died after 7 days instead of 90: the `factory/approle` mount inherited the server-wide `max_lease_ttl = "168h"`, which caps every secret-id regardless of the role's `secret_id_ttl`. The mount is now tuned to a 90-day maximum in Terraform (`auth.tf`), with the matching `vault-admin` grants (`policies.tf`); `identity-secrets`, `control-group-authorizer` and `factory-api` secret-ids re-issued (expire 2026-12-29).

- `ui/app/app.vue` never wrapped `<NuxtPage>` in `<NuxtLayout>`, so a named layout was never applied regardless of `definePageMeta`. Fixed as part of adding the sidebar layout.
- The dashboard footer used `position: fixed`, permanently consuming viewport height on every screen (confirmed via Playwright at both target demo resolutions) and producing a full-page-screenshot rendering artifact on narrow viewports. It is now a normal in-flow footer.
- `docs/architecture.md` described dashboard reads as unauthenticated; the dashboard has required a Keycloak session since Wave 7.
- `docs/operations.md`'s `make up` stack list omitted `identity`.
- `npm --prefix ui run typecheck` crashed outright on a `vue-router`/`@vue/language-core` package-export mismatch (two different `vue-router` majors in the dependency tree — see Removed) and never produced a real type-check result. It now runs to completion; fixing it surfaced 5 genuine type errors in `AppSidebar.vue` (an array literal's inferred element type didn't cover the `risk` field added for the Agent D nav item), now fixed with an explicit `SidebarItem` type.
- Agent D's `classify()` matched `credential_events` on `vault_role` alone, so `D-005`/`D-004b` re-fired on every later re-broadcast of the same credential (issuance, each renewal, and revocation all publish the full row) — observed live as `D-005` recorded 3x for one credential in a single run. The same bug made `D-008` (revocation) unreachable dead code, since the credential_events block above it matched every message first. Now fires only on genuine first issuance; revocation correctly reaches `D-008`. Added `agents/test/agent-d-classify.test.js` as a regression test.
- `POST /api/demo/reset` could race a concurrently-writing `factory-agent-d` (found live, 1/5 backend test runs): under READ COMMITTED, a `create_finding` insert landing between reset's own `DELETE FROM audit_events` and `DELETE FROM demo_runs` statements made the later statement fail an FK check on a row that didn't exist when the batch started, aborting the whole reset. The reset transaction now runs at `REPEATABLE READ`, so it takes one snapshot at its first statement and a concurrent commit from another connection becomes invisible to the rest of it — 8/8 clean `npm --prefix backend test` runs afterward (previously 1-in-5 flaky).
- The backend's own Vault-issued Postgres credential could go stale after a long run with no automatic recovery short of restarting the container (root cause never conclusively established). `GET /api/health` now triggers an immediate out-of-band renewal the moment it observes `db.ok: false` (`backend/src/db.js`'s new `renewNow`), and every renewal attempt — success or failure — is now logged, where previously only failures were.

### Security

- The Vault cluster's literal root token was used routinely for every `terraform apply` and the entitlement check — the one credential this system's own hard-mandatory Sentinel policies cannot constrain (confirmed live: the root token bypasses `require-agent-c-for-db-creds` too, not only `protect-audit-devices`). Replaced with the narrow, periodic `vault-admin` token (see Added). Root is now reserved for `vault operator init`, the first `vault-platform` apply on a fresh cluster, and re-applying that policy's own content. Proven end to end on a real from-scratch cluster rebuild: fresh `vault operator init` → `vault-platform` apply with root → `make vault-admin-bootstrap` → every subsequent step (AppRole `secret_id` generation, `vault-sentinel` apply, `vault-database` apply, entitlement check, a live BAD run issuing a real `factory-bad-role` lease and firing Agent D's `D-005`) using only the admin token, plus explicit confirmation the admin token is denied `vault audit disable`, a direct `database/creds/factory-bad-role` read, and a bare `sys/mounts` listing.
