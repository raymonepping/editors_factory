#!/usr/bin/env bash
# scripts/first-run.sh — from a fresh clone to a running Factory.
#
# The steps of docs/getting-started.md in order. Safe to run again after a
# failure: every step skips or repeats what is already done. The root token is
# used once, for the first vault-platform apply, and never again after that.
set -euo pipefail
cd "$(dirname -- "$0")/.."

step() { printf '\n=== %s\n' "$*"; }
apply() {
  terraform -chdir="terraform/$1" init -input=false >/dev/null
  terraform -chdir="terraform/$1" apply -input=false -auto-approve
}
healthy() { # container, seconds
  local waited=0
  until [ "$(podman inspect "$1" --format '{{.State.Health.Status}}' 2>/dev/null)" = healthy ]; do
    [ "$waited" -lt "$2" ] || {
      echo "$1 is not healthy after $2 s. Look at: podman logs $1" >&2
      exit 1
    }
    sleep 3
    waited=$((waited + 3))
  done
}

step "1/8 Checking this machine"
./scripts/verify-prereqs.sh

step "2/8 Starting Vault"
make vault-up

step "3/8 Setting up Vault (namespace, policies, identities)"
if [ ! -s .secrets/vault/vault-admin-token ]; then
  VAULT_TOKEN=$(jq -er '.root_token' .secrets/vault/cluster-init.json)
  export VAULT_TOKEN
  apply vault-platform
  unset VAULT_TOKEN
fi
make vault-admin-bootstrap
make vault-approle-sync
VAULT_TOKEN=$(cat .secrets/vault/vault-admin-token)
export VAULT_TOKEN
apply vault-sentinel
unset VAULT_TOKEN

step "4/8 Starting Vault's helpers with their new identities"
make vault-up
healthy factory-vault_agent 120

step "5/8 Creating the passwords and tokens"
make vault-secrets-bootstrap
make agents-secrets-sync

step "6/8 Database"
make infra-up
healthy factory-postgres 60
make infra-migrate infra-seed infra-configure-vault

step "7/8 Sign-in (OpenLDAP and Keycloak, the slow one)"
make identity-bootstrap

step "8/8 Model, API, agents and dashboard (the first time this downloads and builds)"
make ollama-up
# Built from this folder's code, also where images of that name exist.
for stack in api agents ui; do ./scripts/compose.sh "$stack" up -d --build; done
healthy factory-api 120
healthy factory-ui 120

cat <<'DONE'

Done. Open http://localhost:3000
Sign in as raymon, barend (operators) or claire (viewer).
Their passwords: compose/identity/ldap/bootstrap.ldif
DONE
