#!/bin/sh
set -eu

if ! command -v podman >/dev/null 2>&1; then
  echo "ERROR: Podman is not installed or is not in PATH." >&2
  exit 1
fi

echo "Podman client"
podman version --format '  version={{.Client.Version}} os={{.Client.OsArch}}'

if [ "$(uname -s)" = "Darwin" ]; then
  echo "Podman machine"
  podman machine list --format '  {{.Name}}: {{.Running}} (cpus={{.CPUs}}, memory={{.Memory}}, disk={{.DiskSize}})'
fi

if ! podman info >/dev/null 2>&1; then
  echo "ERROR: Cannot reach the Podman service. Start it with: podman machine start" >&2
  exit 1
fi

podman info --format 'Podman server
  version={{.Version.Version}}
  platform={{.Host.OS}}/{{.Host.Arch}}
  rootless={{.Host.Security.Rootless}}
  storage={{.Store.GraphRoot}}'

# The same default as scripts/compose.sh.
: "${PODMAN_COMPOSE_PROVIDER:=docker-compose}"
export PODMAN_COMPOSE_PROVIDER
if ! command -v "$PODMAN_COMPOSE_PROVIDER" >/dev/null 2>&1; then
  echo "ERROR: $PODMAN_COMPOSE_PROVIDER is not installed (brew install docker-compose)." >&2
  exit 1
fi
echo "Compose provider"
echo "  $PODMAN_COMPOSE_PROVIDER"
podman compose version

echo "OK: Factory can use Podman."
