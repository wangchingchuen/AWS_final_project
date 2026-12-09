#!/usr/bin/env bash
# Refresh the legacy HTTP origin on every start. The canonical HTTPS origin stays fixed.
set -eu
umask 077
target="${XDG_RUNTIME_DIR:?}/onlyyou-guest-origin.env"
metadata=http://169.254.169.254/latest
token=$(curl --noproxy '*' -fsS --max-time 2 -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' "$metadata/api/token") || token=
ip=
if [[ -n "$token" ]]; then
  ip=$(curl --noproxy '*' -fsS --max-time 2 -H "X-aws-ec2-metadata-token: $token" "$metadata/meta-data/public-ipv4") || ip=
fi
origin=
if [[ "$ip" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then origin="http://$ip:8000"; fi
printf 'ONLYYOU_GUEST_ORIGIN=%s\n' "$origin" > "$target.tmp"
mv -f "$target.tmp" "$target"
