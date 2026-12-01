#!/usr/bin/env bash
# scripts/vault-approle-sync.sh — the AppRole identities in .env.
#
# Writes each role's id, and a new secret-id where the one in .env is missing,
# unknown to Vault or has less than 30 days left. Safe to run at any time;
# prints no secret. factory-api's own secret-id is not here: vault-rotator
# issues and renews that one itself.
set -euo pipefail
umask 077
# shellcheck source=scripts/vault-common.sh
source "$(dirname -- "$0")/vault-common.sh"
cd "$VAULT_PROJECT_ROOT"

ADMIN_TOKEN_FILE="$VAULT_STATE/vault-admin-token"
[ -s "$ADMIN_TOKEN_FILE" ] || {
  echo "No vault-admin token — run 'make vault-admin-bootstrap' first." >&2
  exit 1
}
vault_node_leader
vault_wait unsealed
VAULT_TOKEN=$(cat "$ADMIN_TOKEN_FILE")
export VAULT_TOKEN VAULT_NAMESPACE=factory

role_id() { terraform -chdir=terraform/vault-platform output -raw "$1"; }

# More than 30 days left, or no expiry at all?
still_good() {
  local current
  current=$(env_value "$2")
  case "$current" in '' | '<'*) return 1 ;; esac
  printf '%s' "$current" |
    vault write -format=json "auth/approle/role/$1/secret-id/lookup" secret_id=- 2>/dev/null |
    jq -e '.data.expiration_time
           | startswith("0001") or ((sub("\\.[0-9]+"; "") | fromdate) - now > 30 * 86400)' >/dev/null
}

value=$(role_id factory_api_role_id)
set_env_line FACTORY_VAULT_ROLE_ID "$value"

for entry in \
  identity-secrets:IDENTITY_SECRETS:identity_secrets_role_id \
  approle-rotator:ROTATOR:approle_rotator_role_id \
  control-group-authorizer:CONTROL_GROUP_AUTHORIZER:control_group_authorizer_role_id; do
  IFS=: read -r role prefix output <<<"$entry"
  value=$(role_id "$output")
  set_env_line "${prefix}_ROLE_ID" "$value"
  if still_good "$role" "${prefix}_SECRET_ID"; then
    echo "$role: kept"
  else
    value=$(vault write -f -field=secret_id "auth/approle/role/$role/secret-id")
    set_env_line "${prefix}_SECRET_ID" "$value"
    echo "$role: new secret-id written to .env"
  fi
done
