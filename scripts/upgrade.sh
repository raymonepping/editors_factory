#!/usr/bin/env bash
# scripts/upgrade.sh — pull the latest version from GitHub and put it into
# service: the "After a git pull" steps of START-HERE.md in one command.
#
# Changes nothing when tracked files were edited here, when the branch has
# diverged from GitHub, or when there is nothing new. .env and .secrets/ are
# git-ignored, so they never block it and are never touched by it.
set -euo pipefail
cd "$(dirname -- "$0")/.."

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Files in this folder were edited, so nothing was pulled:" >&2
  git status --short --untracked-files=no >&2
  echo "Keep them with 'git stash', or drop them with 'git restore <file>', then run 'make upgrade' again." >&2
  exit 1
fi

before=$(git rev-parse HEAD)
git pull --ff-only || {
  echo "Could not pull: this copy has commits that GitHub does not have, or GitHub was unreachable. Nothing was changed." >&2
  exit 1
}
after=$(git rev-parse HEAD)

if [ "$before" = "$after" ]; then
  echo "Already up to date. Nothing to do."
  exit 0
fi

printf '\nNew since your last version:\n'
git log --oneline --no-decorate "$before..$after"

# A new make process, so the Makefile that was just pulled is the one used.
printf '\n=== Starting the stacks\n'
make --no-print-directory up
printf '\n=== Putting the new version into service\n'
make --no-print-directory update
make --no-print-directory status

printf '\nDone. Look at the top of CHANGELOG.md: if a step is named there, do it.\n'
