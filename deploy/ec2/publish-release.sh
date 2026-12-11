#!/usr/bin/env bash
set -euo pipefail

: "${ONLYYOU_RELEASE_BUCKET:?Set ONLYYOU_RELEASE_BUCKET to the private release bucket}"
state="$HOME/.local/share/onlyyou"
repo="$state/repo"

# Share the updater's lock so the Git release and running service stay in sync.
exec 9>"$state/update.lock"
flock -n 9 || exit 0

release=$(readlink -f "$state/current")
revision=${release##*/}
if [[ ! "$revision" =~ ^[0-9a-f]{40}$ || "$release" != "$state/releases/$revision" ]]; then
  printf 'OnlyYou has no active Git release.\n' >&2
  exit 1
fi

systemctl --user is-active --quiet onlyyou.service
curl --fail --silent --show-error --max-time 4 http://127.0.0.1:8000/health >/dev/null

key="releases/onlyyou-$revision.tar.gz"
marker="$state/published-release"
if [[ -f "$marker" && $(<"$marker") == "$ONLYYOU_RELEASE_BUCKET/$key" ]]; then
  exit 0
fi

region=${AWS_REGION:-us-east-1}
existing=$(aws s3api list-objects-v2 --region "$region" --bucket "$ONLYYOU_RELEASE_BUCKET" \
  --prefix "$key" --max-items 1 --query 'Contents[0].Key' --output text)
if [[ "$existing" != "$key" ]]; then
  archive=$(mktemp)
  trap 'rm -f -- "$archive"' EXIT
  git -C "$repo" archive --format=tar.gz --output="$archive" "$revision"
  aws s3 cp --only-show-errors --region "$region" "$archive" "s3://$ONLYYOU_RELEASE_BUCKET/$key"
fi

aws s3api head-object --region "$region" --bucket "$ONLYYOU_RELEASE_BUCKET" --key "$key" >/dev/null
printf '%s\n' "$ONLYYOU_RELEASE_BUCKET/$key" > "$marker"
printf 'Release: s3://%s/%s\n' "$ONLYYOU_RELEASE_BUCKET" "$key"
