#!/usr/bin/env bash
# Run as the owner of the onlyyou-web user services, from the unpacked preview.
# The preview contains only changed files. Never rewrite the Git release used by the publisher.
set -euo pipefail
umask 077
state="$HOME/.local/share/onlyyou"
units="$HOME/.config/systemd/user"
settings="$HOME/.config/onlyyou"
base="${ONLYYOU_PREVIEW_BASE:?}"
build="${ONLYYOU_PREVIEW_BUILD:?}"
[[ "$base" =~ ^[0-9a-f]{40}$ && "$build" =~ ^[0-9a-f]{64}$ ]]
exec 9>"$state/update.lock"
flock -w 45 9
original="$state/releases/$base"
[[ "$(readlink -f "$state/current")" == "$original" ]]
[[ "$(pwd -P)" == "$state/staging/$build" ]]
[[ -f staging.env && -f "$original/node_modules/sharp/package.json" ]]
[[ "${ONLYYOU_PUBLIC_ORIGIN:?}" == https://* ]]
grep -Fxq "ONLYYOU_PUBLIC_ORIGIN=$ONLYYOU_PUBLIC_ORIGIN" staging.env
for item in chat public scripts; do
  mkdir -p "$item"
  cp -rn "$original/$item/." "$item/"
done
cp "$original/package.json" .
ln -sfn "$original/node_modules" node_modules
node --check server.mjs
node --check public/app.js
node --check scripts/couple-worker.mjs
node --input-type=module -e "await import('./chat/couple-jobs-aws.mjs'); await import('./chat/schedule-dynamo.mjs')"

mkdir -p "$settings" "$units/onlyyou.service.d" "$units/onlyyou-publish.service.d"
backup=$(mktemp -d "$state/staging/previous.XXXXXX")
files=("$settings/staging.env" "$state/staging-start.sh" "$units/onlyyou-staging-worker.service" "$units/onlyyou.service.d/90-staging.conf" "$units/onlyyou-publish.service.d/90-staging-publish.conf")
for dest in "${files[@]}"; do
  if [[ -f "$dest" ]]; then cp -p "$dest" "$backup/"; fi
done
echo "Staging rollback directory: $backup"
restore() {
  trap - ERR
  set +e
  systemctl --user disable --now onlyyou-staging-worker.service
  for dest in "${files[@]}"; do
    if [[ -f "$backup/${dest##*/}" ]]; then
      cp -p "$backup/${dest##*/}" "$dest"
    else
      unlink "$dest"
    fi
  done
  systemctl --user daemon-reload
  systemctl --user restart onlyyou.service
  if [[ -f "${files[2]}" ]]; then systemctl --user enable --now onlyyou-staging-worker.service; fi
  echo "Restored previous configuration."
  exit 1
}
trap restore ERR
install -m 600 staging.env "${files[0]}"
install -m 700 deploy/ec2/staging-start.sh "${files[1]}"
install -m 600 deploy/ec2/onlyyou-staging-worker.service "${files[2]}"
install -m 600 deploy/ec2/onlyyou-staging.conf "${files[3]}"
install -m 600 deploy/ec2/onlyyou-staging-publish.conf "${files[4]}"
systemctl --user daemon-reload
systemctl --user enable onlyyou-staging-worker.service
systemctl --user restart onlyyou-staging-worker.service onlyyou.service
for attempt in {1..20}; do
  sleep 1
  if systemctl --user is-active --quiet onlyyou-staging-worker.service &&
     curl -fsS --max-time 2 http://127.0.0.1:8000/api/couple/status | grep -q '"asyncEnabled":true' &&
     curl -fsS --max-time 2 http://127.0.0.1:8000/api/account/status | grep -Fq "$ONLYYOU_PUBLIC_ORIGIN" &&
     curl -fsS --max-time 2 http://127.0.0.1:8000/app.js | cmp -s - public/app.js; then
    echo "Staging active: $build"
    exit 0
  fi
done
restore
