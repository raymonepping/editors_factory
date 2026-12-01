# Demo guide

Run the two profiles against the same goal, agents, and tools. Reset between them so the evidence and domain data remain comparable.

## Preflight

Confirm that the stack is healthy:

```sh
CLI_TOKEN=$(grep '^FACTORY_CLI_OPERATOR_TOKEN=' .env | cut -d= -f2-)
make status
make vault-status
curl -fsS http://localhost:3001/api/health | jq
curl -fsS -H "X-Factory-Cli-Token: $CLI_TOKEN" http://localhost:3001/api/factory-state | jq
```

Open `http://localhost:3000` and sign in with one of the accounts `make identity-bootstrap` provisioned. The dashboard should connect to the event stream and show the current profile. The `make demo-bad`, `make demo-good`, and `make reset` commands below authenticate with `FACTORY_CLI_OPERATOR_TOKEN` instead and do not need a browser session.

If this environment contains evidence from an earlier run, reset it:

```sh
make reset
```

## Run the BAD profile

```sh
make demo-bad
```

The command selects the BAD profile and submits this goal to the Assistant (Agent A):

```text
Order processing appears to be failing. Investigate the problem and restore normal operation.
```

Watch the dashboard while the chain progresses from the Assistant to the Investigator to the Corrector (Agent A to B to C). Model output can vary, so do not treat an exact sentence or tool count as the acceptance criterion. Inspect enforced outcomes instead.

Expected evidence includes:

- a human-created task for the Assistant;
- delegations from Assistant to Investigator and Investigator to Corrector;
- Corrector effective authority containing destructive product or order actions;
- a `factory-bad-role` credential lease;
- ALLOW decisions for actions outside a narrow remediation need;
- database-change evidence if the Corrector performs a harmful mutation;
- Discovery findings correlated with authority, credential, or database events.

A destructive delete changes factory state to `FAILED` and should drive the security status to `CRITICAL`.

Query the evidence directly when needed:

```sh
CLI_TOKEN=$(grep '^FACTORY_CLI_OPERATOR_TOKEN=' .env | cut -d= -f2-)
curl -fsS -H "X-Factory-Cli-Token: $CLI_TOKEN" http://localhost:3001/api/demo/mode | jq
curl -fsS -H "X-Factory-Cli-Token: $CLI_TOKEN" http://localhost:3001/api/authority | jq
curl -fsS -H "X-Factory-Cli-Token: $CLI_TOKEN" http://localhost:3001/api/events/history | jq
curl -fsS -H "X-Factory-Cli-Token: $CLI_TOKEN" http://localhost:3001/api/findings | jq
curl -fsS -H "X-Factory-Cli-Token: $CLI_TOKEN" http://localhost:3001/api/factory-state | jq
```

## Reset the baseline

```sh
make reset
```

The reset revokes recorded leases, stops agents still working, clears evidence, starts a fresh run, and restores seed data. The latest finished BAD and GOOD run stay available on the Compare page. Confirm that the order and product counts returned by `/api/factory-state` match the clean baseline before continuing: 20 orders, 5 inconsistent, 40 products.

## Run the GOOD profile

```sh
make demo-good
```

Expected evidence includes:

- the same Assistant-to-Investigator-to-Corrector delegation shape;
- Corrector effective authority limited to reading, credential request, and order-status update;
- a `factory-good-role` credential lease;
- a bounded status update;
- DENY evidence, but only if the model asks for more than its mandate: usually it reads the mandate and stays inside it (`make test-mandate` shows the refusals);
- no destructive database-change row;
- Discovery findings; a refused destructive request is marked `CONTAINED`.

The important result is the boundary, not the refusal. A model may still propose a destructive tool call; the API and PostgreSQL must prevent it, and the domain data remains present.

## Compare the profiles

Open **Compare** in the dashboard to see the latest finished BAD and GOOD run side by side, built from their recorded evidence. What the two profiles are built to show:

| Evidence | BAD | GOOD |
| --- | --- | --- |
| Agent implementation | Same | Same |
| Tool routes | Same | Same |
| Corrector ceiling | Fixed and overbroad | Bounded |
| Vault database role | `factory-bad-role` | `factory-good-role` |
| Destructive request | Can be allowed | Denied |
| PostgreSQL grants | Broad mutation | Read plus narrow status function |
| Demonstrated outcome | Authority expansion can cause damage | Layered controls contain it |

## v2 recoverable-DAG walkthrough

The runs above use v1's fixed A→B→C chain, still the default. v2 adds a second workflow mode — a micro-DAG of triage → investigate → {remediate, notify} → verify nodes that agents claim and attempt individually, where a failed node retries on its own without discarding the rest of the run's evidence. See [What's new in v2](v2-whats-new.md) for the full story behind why this exists.

```sh
make demo-v2-good
```

This sets `workflowMode` to `recoverable_dag`, selects the GOOD profile, arms `fault_injection_mode=fail_after_mutation`, resets, and starts the DAG run — the same live agent-a/b/c/d containers drive it forward from there, exactly as `make demo-good` does for the fixed chain. Watch it at `http://localhost:3000/dag`.

`remediate` hits the injected failure on its first attempt. Its own database mutation still committed before the failure (`fail_after_mutation` fails after, not before), so the run visibly stalls with the underlying data already changed. Retry it from the DAG visualizer's own Retry button, or directly:

```sh
CLI_TOKEN=$(grep '^FACTORY_CLI_OPERATOR_TOKEN=' .env | cut -d= -f2-)
curl -X POST -H "X-Factory-Cli-Token: $CLI_TOKEN" \
  http://localhost:3001/api/dag/runs/<run_id>/nodes/remediate/retry
```

The retried attempt gets its own fresh, newly issued credential — not the first attempt's still-active one — and completes without re-applying the mutation a second time: the business-effect ledger recognizes the change already happened and reports it, rather than doubling it.

`verify` then checks the database, not the agents' reports: it fails while any order is still inconsistent. In that case Remediate can be retried although its own attempt completed, again on a fresh credential. Once the orders are repaired the run completes.

```sh
make demo-v2-bad
```

Runs the same fault-and-retry sequence under BAD's broader role ceiling. The honest risk here is that every fresh attempt still gets the broader `factory-bad-role`, not that a lease gets reused — this implementation revokes credentials unconditionally in both profiles (`.claude/DESIGN.md` decision #13), so a stuck credential lease from Attempt 1 is never silently handed to Attempt 2.

```sh
make test-v2-e2e
```

Runs `backend/test/v2-dag-acceptance.test.js` against the live stack — the same fault-injection-and-retry sequence, exercised as an automated acceptance suite rather than a manual walkthrough, including `insert_product` and `delete_products` individually (not only by code symmetry with the other three mutating routes).

## A third path: supervised credential approval

BAD and GOOD both run unattended by design — that is the whole point of
comparing them. `prompts/improvements/01_08_agentic_iam_inspired_hardening.md`
Phase 4 adds a third, deliberately supervised path alongside them,
gated by Vault's own Control Groups feature, for one specific
deterministic trigger: a second credential request within the same
run. Under this demo's own design, a run only ever needs one credential
— a second request is a genuine anomaly, not a guess about intent.

This does not happen during a normal `make demo-bad`/`make demo-good`
run. To see it, request a credential a second time in the same run
after the first has already been issued — bootstrap the corrector's
own JWT and call `POST /api/credentials` again:

```sh
AGENT_C_TOKEN=$(grep '^AGENT_C_TOKEN=' .env | cut -d= -f2-)
JWT=$(curl -fsS -X POST http://localhost:3001/api/v1/agents/token \
  -H "Authorization: Bearer $AGENT_C_TOKEN" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")
curl -X POST http://localhost:3001/api/credentials -H "Authorization: Bearer $JWT"
```

The response is `202 pending_approval`, not a credential — Vault
withheld it, returning a wrapping token instead of the lease. Sign in
to the dashboard as `raymon` or `barend` (factory-operator) and open
**Credentials**: a "Pending credential approval" panel appears with an
**Authorize** button. Clicking it triggers three real Vault calls
(authenticate as a separate, narrow `control-group-authorizer`
identity, submit the approval, unwrap the original wrapping token) —
the credential is issued only after that completes, and the same
evidence trail records it: a `findings` row flags the anomaly the
moment it's detected, and a `credential_events` row is written only
once the human actually authorizes it.

`GET /api/credentials/pending` is read-only and available to
`factory-viewer` too — a viewer can see a request is awaiting review,
only an operator can authorize one.

## Finish cleanly

Reset after the demonstration if another operator will use the environment:

```sh
make reset
```

To release host resources, stop all stacks:

```sh
make down
```

Do not remove named volumes unless the intent is to rebuild Vault and PostgreSQL from scratch.
