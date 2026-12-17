#!/usr/bin/env bash
# A later release must understand the dedicated work table before it takes over.
set -euo pipefail
state="$HOME/.local/share/onlyyou"
if [[ "$(pwd -P)" == "$state/releases/${ONLYYOU_PREVIEW_BASE:?}" ]] ||
   ! grep -q 'ONLYYOU_COUPLE_TABLE' chat/couple-jobs-aws.mjs; then
  cd "$state/staging/${ONLYYOU_PREVIEW_BUILD:?}"
fi
if [[ "$1" == check-publisher ]]; then
  # Never publish a Git release as tested while serving a different preview.
  [[ "$(pwd -P)" == "$(readlink -f "$state/current")" ]]
  exit
fi
exec /usr/bin/env node "${1:?}"
