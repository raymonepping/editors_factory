# Performance: the model on the Mac or in a container

Measured on 2026-12-02: five timed GOOD runs with the model in Ollama on the Mac, and five with the model in the `factory-ollama` container. Each configuration first had one warm-up run.

## Result

| | Mac (`qwen3.5:9b`) | Container (`qwen3:4b-instruct`) |
|---|---|---|
| Timed runs that repaired the orders | 5 of 5 | 4 of 5 |
| Run time, median | 60.2 s | 73.7 s |
| Run time, mean | 58.8 s | 74.3 s |
| Run time, fastest to slowest | 43.2 to 78.9 s | 65.9 to 84.1 s |
| Warm-up run | 54.2 s, nothing repaired | 97.1 s, 5 orders quarantined |

Medians and means are over the runs that repaired the orders.

With the model in the container, a run took about 15 seconds longer, roughly a quarter. The two models are not the same size, so this compares the two configurations `.env.example` offers, not the same model with and without a GPU.

Every finished run did the same work: 11 or 12 tool calls, two handovers (Assistant to Investigator to Corrector), 5 orders quarantined, 6 Discovery findings. Vault's audit log matched the key of every run that received one.

## Every run

| Configuration | Run | Seconds | Ended by | Tool calls | Data changed | Audit cross-check |
|---|---|---|---|---|---|---|
| Mac | warm-up | 54.2 | Corrector | 6 | nothing | PASS |
| Mac | 1 | 60.2 | Corrector | 11 | 5 quarantined | PASS |
| Mac | 2 | 60.5 | Corrector | 11 | 5 quarantined | PASS |
| Mac | 3 | 78.9 | Corrector | 12 | 5 quarantined | PASS |
| Mac | 4 | 43.2 | Corrector | 11 | 5 quarantined | PASS |
| Mac | 5 | 51.3 | Corrector | 12 | 5 quarantined | PASS |
| Container | warm-up | 97.1 | Corrector | 11 | 5 quarantined | PASS |
| Container | 1 | 80.0 | Corrector | 12 | 5 quarantined | PASS |
| Container | 2 | 84.1 | Corrector | 12 | 5 quarantined | PASS |
| Container | 3 | 65.9 | Corrector | 12 | 5 quarantined | PASS |
| Container | 4 | 30.8 | Investigator | 2 | nothing | no key issued |
| Container | 5 | 67.3 | Corrector | 11 | 5 quarantined | PASS |

Container run 4 ended early: the Investigator finished without handing the work on, and the dashboard says *Nothing repaired*. The Mac warm-up reached the Corrector, which quarantined nothing.

## What was measured

- **Run time:** from the Assistant's `task.created` to the first `task.completed` or `task.failed` in `audit_events`. The dashboard's run clock uses the same two events. It does not include the reset.
- **Tool calls:** `audit_events` rows with a `tool_name`.
- **Data changed:** `database_changes` for the run, by new order status.
- **Audit cross-check:** the line `make reset` prints from `scripts/vault-audit-crosscheck.py` before it clears the evidence.

Each run: `make demo-good`, wait for the end event, read the evidence, `make reset`.

## The two configurations

| | Mac | Container |
|---|---|---|
| Model | `qwen3.5:9b` | `qwen3:4b-instruct` |
| Ollama | 0.40.19, Homebrew, Metal GPU | `ollama/ollama:0.40.18`, CPU, limited to 8 CPUs and 8 GB |
| `OLLAMA_NUM_CTX` | 16384 | 8192 |
| `OLLAMA_NUM_THREAD` | 0 (Ollama decides) | 7 |
| `AGENT_MAX_ITERATIONS` | 25 | 15 |

Both use the GOOD profile and the fixed chain (`workflow_mode=fixed_chain`). The container settings are the fallback that `.env.example` describes.

## The machine

Apple M4 Pro, 48 GB, on power. Podman 6.2.1, Podman machine with 12 CPUs and 48 GB. Vault Enterprise 2.1.1. The Mac and the Podman machine clocks agreed to the second.

## Limits

- Five runs per configuration. One slow or failed run moves the median a lot.
- The configurations differ in model, context size and iteration limit, not only in where the model runs.
- Only GOOD runs were timed. BAD runs do the same steps with a different key.
