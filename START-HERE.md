# Start here

Do the steps in order. Copy, paste, read what it says. That is all.

You need a Mac with Apple silicon, 32 GB of memory, 60 GB of free disk, and half an hour to an hour for the first time, most of it waiting for downloads.

## The first time

- [ ] **1. Install the tools.** You need [Homebrew](https://brew.sh).

  ```sh
  brew install git jq openssl python curl podman docker-compose ollama
  brew install hashicorp/tap/terraform hashicorp/tap/vault
  ```

- [ ] **2. Start Podman and Ollama.** Podman runs the containers, Ollama runs the AI model on the Mac's own graphics chip. Skip the first line if you already have a Podman machine.

  ```sh
  podman machine init --cpus 8 --memory 16384 --disk-size 100
  podman machine start
  brew services start ollama
  ```

- [ ] **3. Get the code.** Not into `Documents`, `Desktop` or `Downloads`: macOS can stop Podman from reading those.

  ```sh
  mkdir -p ~/code && cd ~/code
  git clone https://github.com/raymonepping/editors_factory.git
  cd editors_factory
  ```

- [ ] **4. Make your settings file.**

  ```sh
  cp .env.example .env
  ```

- [ ] **5. Open `.env` and fill in two values.** Search for `YOU FILL THIS IN`. Leave everything else alone.

  ```sh
  open -e .env
  ```

  - `VAULT_LICENSE`: the Vault Enterprise licence. No licence? Ask, before you go on.
  - `POSTGRES_PASSWORD`: make one up, letters and numbers.

- [ ] **6. Check your machine.**

  ```sh
  make verify-prereqs
  ```

  - It says `READY`: go on.
  - It says `FIX`: do what is behind the arrow, then run it again. Do not go on until it says `READY`.

- [ ] **7. Build The Factory.** Get a coffee. It downloads several gigabytes.

  ```sh
  make first-run
  ```

  - It ends with `Done. Open http://localhost:3000`: you are there.
  - It stopped with an error: read the last lines, fix that, and run `make first-run` again. Running it twice breaks nothing.

- [ ] **8. Open <http://localhost:3000> and sign in.** User `raymon` or `barend` can do everything, `claire` can only look. Their passwords are in `compose/identity/ldap/bootstrap.ldif`.

- [ ] **9. Try it.**
  - Press **Run**. Wait for *Finished*. The first run takes a few minutes: the model is loading. After that, about a minute.
  - Press **Reset** (twice). Always reset between two runs: a repaired factory has nothing to repair.
  - Switch from GOOD to BAD. Press **Run**. Wait for *Finished*.
  - Open **Compare**.

## Every other day

| I want to | Type |
|---|---|
| start it | `make up` |
| see if it is healthy | `make status` |
| run the dangerous version | `make demo-bad` |
| run the safe version | `make demo-good` |
| put everything back, after every run | `make reset` |
| stop it | `make down` |

`make demo-bad` and `make demo-good` return at once; the run goes on. Wait for *Finished* on the dashboard before `make reset`.

Before a demo: plug in the power, and free the model's memory with `ollama stop qwen3.5:9b` (it grows over many runs). Then `make demo-bad`, `make reset`, `make demo-good`, `make reset`.

## Getting a new version

`make upgrade` does it all: it pulls the latest version from GitHub, lists what is new, starts the stacks, puts the new version into service and shows `make status`. Then look at the top of `CHANGELOG.md`. If a step is named there, do it.

It stops without changing anything if you edited files in this folder (your `.env` does not count), or if there is nothing new.

Pulled by hand with `git pull`? That alone changes nothing you can see. Run `make up`, then `make update`.

## It does not work

- **First, always:** `make verify-prereqs`
- **After a restart of the Mac:** `podman machine start`, then `make up`. Ollama starts by itself.
- **After the Mac was asleep:** `make up`
- **A run says *Ended early*:** the model forgot to hand the work on. Press Run again.
- **Less than 32 GB, or a run is very slow:** use the small model in a container instead. `.env` says how, right under `OLLAMA_MODEL`.
- **Login or token errors:** usually Podman's clock. `make verify-prereqs` shows it, with the command that fixes it.
- **The dashboard shows the old version:** `make update`
- **Something is red in `make status`:** `podman logs` and its name, for example `podman logs factory-api`
- **Still stuck:** [Troubleshooting](docs/troubleshooting.md). Then ask, and send the output of `make verify-prereqs` and `make status`. They contain no secrets.

## Never

- Never commit or send `.env`, `.secrets/` or `vault-tls/`.
- Never delete `.secrets/`. It holds the only keys to your Vault: without it you start over.
- Never run `podman system prune --volumes`. It deletes the Vault and the database, of every project.

## Start again from nothing

Only when you want to throw everything away: the Vault, its keys, the database and the sign-in accounts. Not for a normal problem.

```sh
make down
podman volume ls --format '{{.Name}}' | grep '^factory-' | grep -v ollama | xargs podman volume rm
rm -rf .secrets vault-tls
make first-run
```

## Every two months

Two login secrets expire after 90 days. This renews them in time:

```sh
make vault-approle-sync
./scripts/compose.sh api up -d --force-recreate
./scripts/compose.sh agents up -d --force-recreate
make identity-up
```
