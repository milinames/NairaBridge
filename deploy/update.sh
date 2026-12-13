#!/usr/bin/env bash
set -euo pipefail

app_dir="${1:-/opt/nairabridge}"
branch="${NAIRABRIDGE_BRANCH:-main}"

cd "$app_dir"

previous_commit="$(git rev-parse HEAD)"
git fetch origin "$branch"
git merge --ff-only "origin/$branch"

docker compose build nairabridge
docker compose up -d --no-deps nairabridge

if ! curl --fail --silent --show-error --max-time 15 http://127.0.0.1:4173/api/status >/dev/null; then
  echo "NairaBridge health check failed after update."
  echo "Previous commit: $previous_commit"
  echo "Rollback manually with: git checkout --detach $previous_commit && docker compose up -d --build --no-deps nairabridge"
  exit 1
fi

echo "NairaBridge is healthy at commit $(git rev-parse --short HEAD)."
