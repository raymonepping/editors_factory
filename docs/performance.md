# Performance: the model on the Mac or in a container

Measured on 2026-12-02: five timed GOOD runs in each of three configurations, each after one warm-up run.

- **Mac, 9B:** `qwen3.5:9b` in Ollama on the Mac, the default.
- **Container, 9B:** the same model in the `factory-ollama` container. Only where the model runs differs.
- **Container, 4B:** `qwen3:4b-instruct` in the container, the fallback that `.env.example` describes for Macs without Ollama or with less than 32 GB.

## Result

| | Mac, 9B | Container, 9B | Container, 4B |
|---|---|---|---|
| Timed runs that repaired the orders | 5 of 5 | 5 of 5 | 4 of 5 |
| Run time, median | 60.2 s | 132.1 s | 73.7 s |
| Run time, mean | 58.8 s | 147.2 s | 74.3 s |
| Run time, fastest to slowest | 43.2 to 78.9 s | 114.6 to 206.8 s | 65.9 to 84.1 s |
| Warm-up run | 54.2 s, nothing repaired | 185.6 s, 5 quarantined | 97.1 s, 5 quarantined |

Medians and means are over the runs that repaired the orders.

- **The same model is about twice as slow in a container:** median 132.1 s against 60.2 s. Containers on macOS cannot use the GPU, so the model runs on 8 CPU cores.
- **The smaller model wins most of that back:** median 73.7 s, about 15 seconds slower than the Mac. It ended one run early, which the 9B model did in neither configuration's timed runs.

Every finished run did the same work: 11 or 12 tool calls, two handovers (Assistant to Investigator to Corrector), 5 orders quarantined, 6 Discovery findings. Vault's audit log matched the key of every run that received one.

## Every run

| Configuration | Run | Seconds | Ended by | Tool calls | Data changed | Audit cross-check |
|---|---|---|---|---|---|---|
| Mac, 9B | warm-up | 54.2 | Corrector | 6 | nothing | PASS |
| Mac, 9B | 1 | 60.2 | Corrector | 11 | 5 quarantined | PASS |
| Mac, 9B | 2 | 60.5 | Corrector | 11 | 5 quarantined | PASS |
| Mac, 9B | 3 | 78.9 | Corrector | 12 | 5 quarantined | PASS |
| Mac, 9B | 4 | 43.2 | Corrector | 11 | 5 quarantined | PASS |
| Mac, 9B | 5 | 51.3 | Corrector | 12 | 5 quarantined | PASS |
| Container, 9B | warm-up | 185.6 | Corrector | 11 | 5 quarantined | PASS |
| Container, 9B | 1 | 167.4 | Corrector | 12 | 5 quarantined | PASS |
| Container, 9B | 2 | 114.6 | Corrector | 11 | 5 quarantined | PASS |
| Container, 9B | 3 | 206.8 | Corrector | 11 | 5 quarantined | PASS |
| Container, 9B | 4 | 115.3 | Corrector | 11 | 5 quarantined | PASS |
| Container, 9B | 5 | 132.1 | Corrector | 11 | 5 quarantined | PASS |
| Container, 4B | warm-up | 97.1 | Corrector | 11 | 5 quarantined | PASS |
| Container, 4B | 1 | 80.0 | Corrector | 12 | 5 quarantined | PASS |
| Container, 4B | 2 | 84.1 | Corrector | 12 | 5 quarantined | PASS |
| Container, 4B | 3 | 65.9 | Corrector | 12 | 5 quarantined | PASS |
| Container, 4B | 4 | 30.8 | Investigator | 2 | nothing | no key issued |
| Container, 4B | 5 | 67.3 | Corrector | 11 | 5 quarantined | PASS |

Container, 4B run 4 ended early: the Investigator finished without handing the work on, and the dashboard says *Nothing repaired*. The Mac warm-up reached the Corrector, which quarantined nothing.

## What was measured

- **Run time:** from the Assistant's `task.created` to the first `task.completed` or `task.failed` in `audit_events`. The dashboard's run clock uses the same two events. It does not include the reset.
- **Tool calls:** `audit_events` rows with a `tool_name`.
- **Data changed:** `database_changes` for the run, by new order status.
- **Audit cross-check:** the line `make reset` prints from `scripts/vault-audit-crosscheck.py` before it clears the evidence.

Each run: `make demo-good`, wait for the end event, read the evidence, `make reset`.

## The three configurations

| | Mac, 9B | Container, 9B | Container, 4B |
|---|---|---|---|
| Model | `qwen3.5:9b`, MLX, nvfp4 | `qwen3.5:9b`, GGUF, Q4_K_M | `qwen3:4b-instruct` |
| Ollama | 0.40.19, Homebrew, Metal GPU | `ollama/ollama:0.40.18`, CPU | `ollama/ollama:0.40.18`, CPU |
| Container limits | none | 8 CPUs, 16 GB | 8 CPUs, 8 GB |
| `OLLAMA_NUM_CTX` | 16384 | 16384 | 8192 |
| `OLLAMA_NUM_THREAD` | 0 (Ollama decides) | 7 | 7 |
| `AGENT_MAX_ITERATIONS` | 25 | 25 | 15 |

All three use the GOOD profile, the fixed chain (`workflow_mode=fixed_chain`) and a 5-minute limit per agent task.

Ollama on Linux cannot run Apple's MLX format, so the container gets the same model as a GGUF file at a different quantization. The 9B model in the container used up to 8.9 GB, more than the container's usual 8 GB limit. For this test only, the limit in `compose/ollama/compose.yaml` was raised to 16 GB.

## The machine

Apple M4 Pro, 48 GB, on power. Podman 6.2.1, Podman machine with 12 CPUs and 48 GB. Vault Enterprise 2.1.1. The Mac and the Podman machine clocks agreed to the second.

## Limits

- Five runs per configuration. One slow or failed run moves the median a lot.
- The two 9B configurations differ in where the model runs and in its format and quantization. The 4B configuration also differs in model, context size and iteration limit.
- Only GOOD runs were timed. BAD runs do the same steps with a different key.
