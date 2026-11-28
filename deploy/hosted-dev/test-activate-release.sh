#!/usr/bin/env bash
set -euo pipefail

activate=$(realpath "$(dirname "$0")/activate-release.sh" 2>/dev/null)
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
cd "$scratch"

old=1111111111111111111111111111111111111111
new=2222222222222222222222222222222222222222
obsolete=3333333333333333333333333333333333333333
manual=4444444444444444444444444444444444444444
failed=5555555555555555555555555555555555555555
mkdir -p "releases/$old" "releases/$obsolete" "releases/$manual" \
  bundle/apps/api/dist bundle/apps/web/dist bin
touch "releases/$obsolete/.github-actions-release" bundle/apps/api/dist/main.js
printf '<!doctype html>\n' > bundle/apps/web/dist/index.html
tar -czf release.tgz -C bundle apps
ln -s "$PWD/releases/$old" current

cat > bin/systemctl <<'EOF'
#!/usr/bin/env bash
set -eu
[[ "$*" == 'restart medspread.service' ]]
test -s .github-actions-backups/latest.sqlite
if [[ $(readlink current) == */5555555555555555555555555555555555555555 ]]; then
  touch failed-restart
  exit 1
fi
touch restarted
EOF
printf '#!/usr/bin/env bash\nprintf '\''{"status":"ok"}'\''\n' > bin/curl
chmod +x bin/systemctl bin/curl
export PATH="$PWD/bin:$PATH"

printf 'invalid SQLite data\n' > sandbox.sqlite
cp release.tgz invalid-attempt.tgz
if bash "$activate" "$new" "$PWD/invalid-attempt.tgz" "$PWD/sandbox.sqlite"; then
  echo 'Activation unexpectedly accepted an invalid backup source' >&2
  exit 1
fi
[[ $(readlink current) == "$PWD/releases/$old" && ! -e restarted ]]

rm sandbox.sqlite
sqlite3 sandbox.sqlite 'CREATE TABLE patient (name); INSERT INTO patient VALUES ("Fictional");'
if ! bash "$activate" "$new" "$PWD/release.tgz" "$PWD/sandbox.sqlite"; then
  echo 'A valid release with a readable database did not activate' >&2
  exit 1
fi
[[ $(readlink current) == "$PWD/releases/$new" && -e restarted ]]
[[ $(readlink .github-actions-previous) == "$PWD/releases/$old" ]]
[[ -d releases/$old && -d releases/$manual && ! -e releases/$obsolete ]]
[[ $(sqlite3 .github-actions-backups/latest.sqlite 'SELECT name FROM patient;') == Fictional ]]

sqlite3 sandbox.sqlite 'UPDATE patient SET name = "Before failed switch";'
tar -czf retry.tgz -C bundle apps
bash "$activate" "$new" "$PWD/retry.tgz" "$PWD/sandbox.sqlite"
[[ $(readlink .github-actions-previous) == "$PWD/releases/$old" ]]
[[ $(sqlite3 .github-actions-backups/latest.sqlite 'SELECT name FROM patient;') == Fictional ]]

for attempt in first retry; do
  rm -f restarted failed-restart
  tar -czf failed.tgz -C bundle apps
  if bash "$activate" "$failed" "$PWD/failed.tgz" "$PWD/sandbox.sqlite"; then
    echo 'Activation unexpectedly succeeded with a failed restart' >&2
    exit 1
  fi
  [[ -e failed-restart && -e restarted && $(readlink current) == "$PWD/releases/$new" ]]
  [[ $(sqlite3 .github-actions-backups/latest.sqlite 'SELECT name FROM patient;') == 'Before failed switch' ]]
  sqlite3 sandbox.sqlite "UPDATE patient SET name = 'After $attempt attempt';"
done
[[ $(sqlite3 sandbox.sqlite 'SELECT name FROM patient;') == 'After retry attempt' ]]
echo 'Activation checks passed'
