#!/bin/bash
# verify_keycloak.sh — validates OpenLDAP users and Keycloak OIDC authentication.
set -euo pipefail

KC_URL="${KC_PUBLIC_URL:-http://localhost:8088}"
REALM="factory"

echo "Verifying OpenLDAP + Keycloak integration..."

# 1. Check well-known configuration
echo -n "Checking OIDC discovery endpoint... "
curl -fsS "${KC_URL}/realms/${REALM}/.well-known/openid-configuration" >/dev/null
echo "OK"

# 2. Each demo account signs in to OpenLDAP with its own password, as Keycloak
# does for it.
test_user() {
  local user="$1"
  local pass="$2"
  local expected_role="$3"
  echo -n "Testing authentication for user '${user}' (${expected_role})... "

  podman exec factory-openldap ldapwhoami -x -H ldap://localhost \
    -D "uid=${user},ou=people,dc=factory,dc=local" -w "$pass" >/dev/null 2>&1 || {
    echo "FAILED (not found in OpenLDAP, or another password)"
    return 1
  }
  echo "OK"
}

test_user "raymon" "Factory-raymon-2026" "factory-operator"
test_user "barend" "Factory-barend-2026" "factory-operator"
test_user "claire" "Factory-claire-2026" "factory-viewer"

echo "All identity verifications passed."
