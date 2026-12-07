#!/usr/bin/env bash
set -euo pipefail

state="$HOME/.local/share/onlyyou"
repo="$state/repo"
mkdir -p "$state/releases"
exec 9>"$state/update.lock"
flock -n 9 || exit 0

timeout 20s git -C "$repo" fetch --no-tags origin refs/heads/main
revision=$(git -C "$repo" rev-parse FETCH_HEAD)
current=$(readlink "$state/current" || true)
release="$state/releases/$revision"
if [[ "$current" == "$release" ]]; then
  exit 0
fi

stage=$(mktemp -d "$state/releases/.stage.XXXXXXXX")
trap 'if [[ -d "$stage" ]]; then find "$stage" -depth -delete; fi' EXIT
if [[ ! -d "$release" ]]; then
  git -C "$repo" archive "$revision" | tar -x -C "$stage"
  node --check "$stage/server.mjs"
  node --check "$stage/public/app.js"
  for asset in index.html style.css partner.jpg; do
    test -s "$stage/public/$asset"
  done
  if [[ -f "$stage/package-lock.json" ]]; then
    npm ci --prefix "$stage" --omit=dev --ignore-scripts --no-audit --no-fund
  fi
  mv -T "$stage" "$release"
fi

activate() {
  ln -sfn "$1" "$state/next"
  mv -Tf "$state/next" "$state/current"
}

healthy() {
  for ((attempt = 1; attempt <= 10; attempt++)); do
    if systemctl --user is-active --quiet onlyyou.service &&
       curl --fail --silent --max-time 1 http://127.0.0.1:8000/health >/dev/null; then
      return 0
    fi
    sleep 1
  done
  return 1
}

activate "$release"
if systemctl --user restart onlyyou.service && healthy; then
  printf 'Deployed %s\n' "$revision"
  exit 0
fi

printf 'Deployment failed for %s\n' "$revision" >&2
if [[ -n "$current" ]]; then
  activate "$current"
  systemctl --user restart onlyyou.service
  healthy || printf 'Rollback health check failed\n' >&2
else
  rm -f -- "$state/current"
  systemctl --user stop onlyyou.service
fi
exit 1
