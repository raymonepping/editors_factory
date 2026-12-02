#!/usr/bin/env bash
# scripts/verify-prereqs.sh — is everything The Factory needs on this machine?
# Changes nothing and prints no secrets. Exit 1 when something must be fixed.
set -uo pipefail
cd "$(dirname -- "$0")/.." || exit 1

must=0
should=0
ok() { printf '  ok    %s\n' "$1"; }
bad() {
  must=$((must + 1))
  printf '  FIX   %s\n        -> %s\n' "$1" "$2"
}
warn() {
  should=$((should + 1))
  printf '  look  %s\n        -> %s\n' "$1" "$2"
}
env_value() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -1 | tr -d "\"'\r"; }
# at_least 22.0 25.2.1: is the second version the first one or newer?
at_least() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -1)" = "$1" ]; }

# tool NAME MINIMUM VERSION-COMMAND INSTALL-HINT
tool() {
  local name=$1 min=$2 version
  command -v "$name" >/dev/null 2>&1 || {
    bad "$name is not installed" "$4"
    return
  }
  version=$(bash -c "$3" 2>/dev/null | grep -oE '[0-9]+(\.[0-9]+)+' | head -1)
  if [ -n "$min" ] && ! at_least "$min" "${version:-0}"; then
    bad "$name ${version:-?} is too old (needs $min)" "$4"
  else
    ok "$name ${version:-}"
  fi
}

echo "1. Tools"
tool git "" 'git --version' 'brew install git'
tool make "" 'make --version' 'xcode-select --install'
tool curl "" 'curl --version' 'brew install curl'
tool podman 5.0 'podman --version' 'brew install podman'
tool docker-compose 2.0 'docker-compose --version' 'brew install docker-compose'
tool terraform 1.7 'terraform version' 'brew install hashicorp/tap/terraform'
tool vault 1.19 'vault version' 'brew install hashicorp/tap/vault'
tool jq 1.6 'jq --version' 'brew install jq'
tool openssl "" 'openssl version' 'brew install openssl'
tool python3 3.9 'python3 --version' 'brew install python'
if command -v node >/dev/null 2>&1 && at_least 22.0 "$(node --version | tr -d v)"; then
  ok "node $(node --version | tr -d v) (only for the tests)"
else
  warn "node 22 or newer is not installed" 'only needed to run the tests: brew install node'
fi

echo "2. Podman"
if ! podman info >/dev/null 2>&1; then
  bad "Podman does not answer" 'podman machine init --cpus 8 --memory 16384 --disk-size 100 (only once), then: podman machine start'
else
  ok "Podman is running"
  memory=$(($(podman info --format '{{.Host.MemTotal}}') / 1024 / 1024 / 1024))
  if [ "$memory" -ge 11 ]; then ok "$memory GB of memory"; else
    warn "$memory GB of memory for Podman, 12 or more is advised" 'podman machine stop && podman machine set --memory 16384 && podman machine start'
  fi
  cpus=$(podman info --format '{{.Host.CPUs}}')
  if [ "$cpus" -ge 6 ]; then ok "$cpus processors"; else
    warn "$cpus processors for Podman, 6 or more is advised" 'podman machine stop && podman machine set --cpus 8 && podman machine start'
  fi
  free=$(podman info --format '{{.Store.GraphRootAllocated}} {{.Store.GraphRootUsed}}' |
    awk '{printf "%d", ($1 - $2) / 1073741824}')
  if [ "$free" -ge 20 ]; then ok "$free GB of free disk in Podman"; else
    warn "$free GB of free disk in Podman, 20 is advised for the first start" 'podman system df shows what is using it'
  fi
  if [ "$(uname -s)" = Darwin ]; then
    if podman machine ssh "test -r '$PWD/Makefile'" 2>/dev/null; then ok "Podman can read this folder"; else
      bad "Podman cannot read this folder" "clone the repository somewhere under $HOME that is not protected, such as ~/code"
    fi
    drift=$(($(date +%s) - $(podman machine ssh date +%s 2>/dev/null || date +%s)))
    clock_fix='podman machine ssh "sudo date -u -s @$(date +%s) && sudo systemctl restart chronyd"'
    if [ "${drift#-}" -le 10 ]; then
      ok "Podman's clock is right"
    elif [ "${drift#-}" -le 60 ]; then
      warn "Podman's clock is ${drift#-} s off" "$clock_fix"
    else
      bad "Podman's clock is ${drift#-} s off: logins and tokens will fail" "$clock_fix"
    fi
  fi
fi

echo "3. Ports"
# The folder a running Factory container was started from.
copy_of() {
  podman inspect "$1" --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' 2>/dev/null |
    sed 's|/compose/[^/]*$||'
}

check_port() { # port, what to do when something else has it
  local owner copy
  owner=$(podman ps --format '{{.Names}} {{.Ports}}' 2>/dev/null | awk -v p=":$1->" 'index($0, p) {print $1; exit}')
  copy=$([ -n "$owner" ] && copy_of "$owner")
  case "$owner" in
  factory-*) if [ "$copy" = "$PWD" ]; then ok "$1 (in use by $owner)"; else
    other_copy=$copy
  fi ;;
  ?*) bad "port $1 is taken by container $owner" "stop that project first" ;;
  *)
    if (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; then
      bad "port $1 is taken" "${2:-find out by what: lsof -nP -iTCP:$1 -sTCP:LISTEN}"
    else
      ok "$1 is free"
    fi
    ;;
  esac
}
other_copy=
for port in 3000 3001 5432 8085 8088 18190 18200 18201 18202; do check_port "$port"; done
[ -z "$other_copy" ] || bad "another copy of The Factory is running, in $other_copy" "cd $other_copy && make down"

# Volumes do not record their folder, but Vault data without its keys here
# belongs to another copy, or to an attempt whose keys are gone.
if podman volume exists factory-vault_vault-1-data 2>/dev/null && [ ! -s .secrets/vault/cluster-init.json ]; then
  bad "this machine already has a Factory Vault, and its keys are not in this folder" \
    "use the copy it belongs to; or, if you are sure it is not needed, see \"Start again from nothing\" in START-HERE.md"
fi

echo "4. Your settings (.env)"
if [ ! -f .env ]; then
  bad "there is no .env" 'cp .env.example .env'
else
  ok ".env exists"
  case "$(env_value POSTGRES_PASSWORD)" in
  '' | change-me-*) bad "POSTGRES_PASSWORD is not set" 'in .env, make up a password (letters and numbers)' ;;
  *) ok "POSTGRES_PASSWORD is set" ;;
  esac
  case "$(env_value VAULT_LICENSE)" in
  '' | '<'*) bad "VAULT_LICENSE is not set" 'in .env, paste the Vault Enterprise licence you were given' ;;
  *) ok "VAULT_LICENSE is set" ;;
  esac
  ollama=$(env_value OLLAMA_ADDR | sed 's/host\.[a-z]*\.internal/127.0.0.1/')
  case "$ollama" in
  '' | *factory-ollama*)
    ok "the model runs in a container"
    check_port 11434 'Ollama is already running on this Mac: quit it, or see "Run the model on the Mac" in docs/operations.md'
    ;;
  *)
    if curl -fsS -m 5 "$ollama/api/tags" >/dev/null 2>&1; then ok "Ollama answers on this Mac"; else
      bad "OLLAMA_ADDR is set, but no Ollama answers there" 'brew install ollama && brew services start ollama'
    fi
    ;;
  esac
fi

echo "5. Internet (only the first start needs it)"
for url in https://registry-1.docker.io/v2/ https://registry.terraform.io https://registry.npmjs.org https://registry.ollama.ai; do
  if curl -sS -m 10 -o /dev/null "$url" 2>/dev/null; then ok "$url"; else
    warn "cannot reach $url" 'VPN or proxy? Without it the first start cannot download'
  fi
done

echo
if [ "$must" -gt 0 ]; then
  echo "NOT READY: $must thing(s) to FIX, see above. Then run this again."
  exit 1
fi
echo "READY.$([ "$should" -gt 0 ] && echo " ($should thing(s) to look at, not blocking)")"
