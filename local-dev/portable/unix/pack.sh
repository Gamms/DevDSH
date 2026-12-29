#!/bin/bash
set -euo pipefail
target=$1
case "$target" in
  linux-x64) ext=sh; name=linux-x64 ;;
  darwin-arm64|darwin-x64) ext=command; name=macos-${target#darwin-} ;;
  *) exit 2 ;;
esac
out="DevDSH-0.4.0-rc.1-$name.tar.gz"
sed -e "s/TARGET/$target/g" -e "s/\.EXT/.$ext/g" "$(dirname "$0")/START.txt" > "$target/DevDSH/START.txt"
bash -n "$target/DevDSH/DevDSH-Web.$ext"
bash -n "$target/DevDSH/DevDSH-Desktop.$ext"
test ! -e "$target/DevDSH/data"
test -z "$(find "$target/DevDSH" -xtype l -print -quit)"
tar --sort=name --owner=0 --group=0 --numeric-owner -C "$target" -cf - DevDSH | gzip -2 > "$out"
tar -tzf "$out" > "$out.files"
if grep -E '^DevDSH/(data|backups)/|/(\.env|\.npmrc|\.git|\.freehand|\.credentials.yaml)(/|$)|\.log$' "$out.files"; then exit 1; fi
sha256sum "$out" > "$out.sha256"
cat "$out.sha256"
