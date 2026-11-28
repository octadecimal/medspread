#!/usr/bin/env bash
set -euo pipefail
umask 022

# Run from /opt/medspread under the deployment lock.
revision=$1
archive=$2
database=$3
[[ "$revision" =~ ^[0-9a-f]{40}$ ]]
test -f "$database"
test -d current

release="$PWD/releases/$revision"
backup_dir=.github-actions-backups
pending="$backup_dir/pending-revision"
stage=
backup=
cleanup() {
  if [[ -n "$stage" ]]; then rm -rf -- "$stage"; fi
  if [[ -n "$backup" ]]; then rm -f -- "$backup"; fi
  rm -f -- "$archive"
}
trap cleanup EXIT

if [[ ! -d "$release" ]]; then
  stage=$(mktemp -d releases/.build.XXXXXXXX)
  tar --extract --gzip --file "$archive" --directory "$stage" --no-same-owner
  touch "$stage/.github-actions-release"
  chmod 0755 "$stage"
fi
prepared=${stage:-$release}
test -f "$prepared/apps/api/dist/main.js"
test -s "$prepared/apps/web/dist/index.html"

active=$(readlink -f current)
if [[ "$active" != "$release" ]]; then
  # Retrying a failed release must keep the snapshot from before its migrations.
  if [[ ! -f "$pending" || "$(< "$pending")" != "$revision" ]]; then
    install -d -m 0700 "$backup_dir"
    backup=$(mktemp "$backup_dir/.new.XXXXXXXX.sqlite")
    sqlite3 -bail -cmd '.timeout 10000' "$database" ".backup '$backup'"
    [[ "$(sqlite3 -bail "$backup" 'PRAGMA quick_check;')" == ok ]]
    if [[ -f "$backup_dir/latest.sqlite" ]]; then
      mv -f "$backup_dir/latest.sqlite" "$backup_dir/previous.sqlite"
    fi
    mv -f "$backup" "$backup_dir/latest.sqlite"
    backup=
    printf '%s\n' "$revision" > "$pending"
  fi

  if [[ -n "$stage" ]]; then
    mv -T "$stage" "$release"
    stage=
  fi
  ln -sfn "$active" .github-actions-previous
  ln -sfn "$release" .github-actions-next
  mv -Tf .github-actions-next current
fi

previous=$(readlink -f .github-actions-previous)
restart_and_check() {
  local health
  systemctl restart medspread.service &&
    health=$(curl --fail --silent --show-error --max-time 5 --retry 10 \
      --retry-connrefused --retry-delay 1 http://127.0.0.1:3000/api/health) &&
    [[ "$health" == '{"status":"ok"}' ]]
}
if ! restart_and_check; then
  echo "Local API health check failed for $revision." >&2
  if [[ -f "$pending" && "$(< "$pending")" == "$revision" && -d "$previous" && "$previous" != "$release" ]]; then
    if ln -sfn "$previous" .github-actions-next && mv -Tf .github-actions-next current && restart_and_check; then
      echo "Restarted previous release $previous. The database was kept in place." >&2
      if [[ -f "$release/.github-actions-release" ]]; then rm -rf -- "$release"; fi
    else
      echo "Previous release recovery requires investigation." >&2
    fi
  fi
  exit 1
fi
if [[ -f "$pending" && "$(< "$pending")" == "$revision" ]]; then rm -f -- "$pending"; fi

for marker in releases/*/.github-actions-release; do
  candidate=${marker%/*}
  if [[ -f "$marker" && "$candidate" =~ ^releases/[0-9a-f]{40}$ &&
        "$PWD/$candidate" != "$release" && "$PWD/$candidate" != "$previous" ]]; then
    rm -rf -- "$candidate"
  fi
done
