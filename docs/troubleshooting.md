# Troubleshooting

Start with `make status`, `make vault-status`, and the API health endpoint. A running container is not proof that its dependencies are usable.

## Vault services fail during first start

Use `make vault-up`. Do not replace it with a direct Compose start of every Vault service.

The bootstrap must start the transit-seal server, create its token file, and only then start the three main nodes. Starting all nodes early can cause Podman to create the missing token bind source as a directory. The main nodes then fail auto-unseal authorization.

If `.secrets/vault/transit-token` is a directory, stop the Vault stack and inspect the local bootstrap state before removing anything. Recovery material is sensitive, and deleting the wrong file can require a full rebuild.

## Vault is sealed after restart

```sh
make vault-status
make vault-unseal
```

Restart the API and agents after Vault becomes healthy if their startup checks already failed.

## Vault Agent is unhealthy

Confirm that `.env` has real values for `FACTORY_VAULT_ROLE_ID`, `ROTATOR_ROLE_ID` and `ROTATOR_SECRET_ID`; `make vault-approle-sync` writes them. `vault-rotator` issues the secret ID that Vault Agent logs in with.

Inspect logs:

```sh
podman logs factory-vault_rotator
podman logs factory-vault_agent
```

If the AppRole values were added after Vault first started, run `make vault-up` again.

## API health reports a database error

The API uses a Vault-issued `factory-backend-role` credential. Check Vault Agent, Vault, and PostgreSQL first:

```sh
curl -fsS http://localhost:3001/api/health | jq
podman logs factory-api
podman logs factory-postgres
```

During implementation, backend database authentication failed twice after a long run and recovered after the API restarted. The root cause is now established (`prompts/hardening/02_00_backend_db_credential_reliability.md`): `GET /api/health`'s own db check ran `pool.query("SELECT 1")`, and a `pg.Pool` reuses already-open connections — PostgreSQL does not retroactively kill a session just because the role behind it was later dropped by Vault's own lease revocation, so a query landing on one of those still-open connections kept succeeding even after the credential backing the pool had been fully revoked, masking the failure indefinitely. `/api/health`'s db check now opens a throwaway, never-pooled connection with the current credential on every call (`backend/src/db.js`'s `verifyCredentialFresh`), so `db.ok` means the credential can open a real connection right now, not "the pool happened to have a working one already open." The out-of-band renewal this triggers on failure (`db.js`'s `renewNow`) is unchanged. The proactive side also moved off a single long-delay `setTimeout` (due once, at 80% of the credential's TTL) onto a short-interval heartbeat (`RENEWAL_HEARTBEAT_MS`, 60s) that re-evaluates the credential's age every tick — self-correcting by construction, since a single missed tick isn't a lost callback the way the old design's single timer firing exactly once, or not at all with no trace, was. Confirmed live: revoking the pool's own credential (`ALTER ROLE ... NOLOGIN` on the underlying Postgres role — the same observable effect Vault's own revocation produces) was caught and self-healed automatically within one container healthcheck interval, no restart needed, with both the detection and the recovery logged (`podman logs factory-api | grep '\[db\]'`). Treat a `db.ok: false` that persists across several health checks as worth investigating: capture the logged renewal attempts before restarting the API.

## Agent C receives a Sentinel denial

The database credential paths require a child token with `factory_agent=agent-c` metadata. An untagged token must be denied.

Confirm that the API uses its current credential-broker path and that `terraform/vault-sentinel` is applied. Do not attempt to pass an agent identity through a custom HTTP header; Vault Sentinel cannot inspect request headers through its request object in this flow.

## GOOD status updates fail in PostgreSQL

Reapply the database module:

```sh
make infra-configure-vault
```

The bounded role calls `set_order_status`; it does not rely on a column-level grant. The Vault PostgreSQL plugin dropped that grant during live testing, so the database function is the supported boundary.

## Reset fails

`make reset` needs the API, PostgreSQL and migration 014 (`make infra-migrate`, then `make infra-configure-vault` so the backend role may execute `factory_reset_catalog()`).

```sh
make api-up
make infra-up
make reset
```

A reset fails as a whole if the catalog cannot be restored. A credential issued before `make infra-configure-vault` lacks the grant: recreate `factory-api` to get a new one.

## Agents time out or loop

Check that Ollama has the configured model:

```sh
curl -fsS http://localhost:11434/api/tags | jq
make ollama-logs
make agents-logs
```

The defaults, 15 iterations, 300 seconds per task, 600 output tokens per turn (`OLLAMA_MAX_TOKENS`) and an 8192-token context (`OLLAMA_NUM_CTX`), reflect observed behavior of `qwen3:4b-instruct` on CPU. Ollama rejects a prompt larger than the context with a 400 error. Raising the limits can hide a model or prompt problem and make a live demo stall longer. Diagnose the failed tool sequence before changing them.

On a Mac, check `pmset -g batt` first: at 3% battery with a charger that did not charge it, the same model fell from 37 to 4 tokens per second and every run timed out.

## Dashboard does not update

Test the event stream directly:

```sh
CLI_TOKEN=$(grep '^FACTORY_CLI_OPERATOR_TOKEN=' .env | cut -d= -f2-)
curl -N -H "X-Factory-Cli-Token: $CLI_TOKEN" http://localhost:3001/api/events/stream
```

Then inspect UI and API logs. The dashboard loads historical evidence first and appends live server-sent events. A browser reload should therefore retain the current run's timeline.

If source changed but the container did not, rebuild it:

```sh
make ui-build
```

## v2: a DAG node stays "runnable" and never progresses

`POST /api/dag/tasks/claim` only assigns work when the matching agent container is actually polling for it (`agents/src/dagWorker.js`). If an agent container was stopped for manual testing, or crashed and did not restart, its node sits in `runnable` state indefinitely — nothing else claims it. Confirm the relevant agent is up before assuming the orchestrator is stuck:

```sh
podman logs factory-agent-a
podman logs factory-agent-b
podman logs factory-agent-c
./scripts/compose.sh agents up -d --force-recreate
```

## v2: `PUT /api/demo/workflow-mode` or `/api/demo/fault-injection-mode` returns 409

Both routes reject a switch while `dag_runs.status = 'running'` for the active run — switching mode mid-run would orphan that run's nodes from a workflow mode they no longer match. Let the current DAG run finish, or `make reset` to end it, before switching.

## v2: agent backlog races manual DAG testing

The same self-inflicted backlog pattern gotcha #2 in `.claude/CLAUDE.md` describes for v1 applies to v2 as well, with an added wrinkle: live agent-a/b/c containers keep polling `POST /api/dag/tasks/claim` continuously, so driving a DAG run manually with `curl` (to force an exact fault-injection sequence, say) races the agents' own automatic claims for the same runnable nodes. The reliable way to drive a run manually is to stop the agents first:

```sh
podman stop factory-agent-a factory-agent-b factory-agent-c
# drive the run step by step manually
./scripts/compose.sh agents up -d --force-recreate
```

## A BAD or GOOD run looks different than expected

Model phrasing and tool selection can vary. Judge the run by authority decisions, credential role, database changes, and findings, not by an exact transcript.

Reset and retry from clean data:

```sh
make reset
make demo-good
```

If a destructive operation succeeds under GOOD, preserve the evidence and stop. That result indicates a security regression in policy, Vault configuration, or PostgreSQL grants.

## Two copies of the repository on one Mac

Both copies use the same container names, ports and volume names (`factory-*`). A second copy started next to the first one does not get a lab of its own: it finds the first copy's volumes, and its Vault refuses to start, because the keys for that Vault are in the other folder's `.secrets/vault/`.

`make verify-prereqs` reports both cases: "another copy of The Factory is running, in <folder>", and "this machine already has a Factory Vault, and its keys are not in this folder". Use one copy at a time. To try a fresh pull on a Mac that already runs the lab, back up the first copy's volumes, remove them, test, and restore them afterwards (next section).

`make first-run` builds the API, agent and dashboard images from its own folder. Before 2026-12-02 it started whatever images of that name were already there, built from the other copy's code.

## Restoring the volumes from a backup

```sh
# Backup, with the stack down:
mkdir -p backups/volumes && chmod 700 backups/volumes
for v in $(podman volume ls --format '{{.Name}}' | grep '^factory-' | grep -v ollama); do
  podman volume export "$v" --output "backups/volumes/$v.tar"
done

# Restore, with the stack down:
for f in backups/volumes/*.tar; do
  v=$(basename "$f" .tar)
  podman volume rm "$v" 2>/dev/null
  # The labels let Compose recognise the volume as its own again.
  podman volume create --label com.docker.compose.project="${v%%_*}" \
    --label com.docker.compose.volume="${v#*_}" "$v" && podman volume import "$v" "$f"
done
```

Without the two labels everything still works, but every `make up` warns: `volume "factory-vault_vault-1-data" already exists but was not created by Docker Compose`.

The backup holds secrets in plain text (identity passwords, AppRole IDs). Keep it private, and delete it when it is no longer needed.

`podman volume import` restores the files with their owners, but leaves each volume's own top folder owned by root. Containers that run as an ordinary user then cannot write there. Seen on 2026-12-02: `vault-rotator` restarted over and over with `chmod: /run/approle: Operation not permitted`; Vault, Vault Agent and the identity volumes would have failed on their next new file. PostgreSQL and OpenLDAP fix their own folder on start. Give every top folder the owner of its files before `make up`:

```sh
args=(); cmds=""
for f in backups/volumes/*.tar; do
  v=$(basename "$f" .tar)
  owner=$(tar -tvf "$f" | grep -v '^d' | head -1 | awk '{print $3":"$4}')
  args+=(-v "$v:/v/$v"); cmds="$cmds chown $owner /v/$v;"
done
podman run --rm --user 0 "${args[@]}" --entrypoint sh \
  docker.io/hashicorp/vault-enterprise:2.1.1-ent -c "$cmds chmod 700 /v/factory-vault_vault-approle-credentials"
make up
```

The restore worked when Vault unseals with this folder's keys, `/api/health` reports Vault and the database as ok, and Compare shows the runs from before the backup.
