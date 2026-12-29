#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
root=$PWD
export DSH_DESKTOP_DSH_DIR="$root/versions/$(cat current.txt)"
export DEVDSH_DATA_ROOT="${DEVDSH_DATA_ROOT:-$root/data}"
mkdir -p "$DEVDSH_DATA_ROOT"
DEVDSH_DATA_ROOT=$(cd "$DEVDSH_DATA_ROOT" && pwd)
cd "$DSH_DESKTOP_DSH_DIR"
export DSH_DESKTOP_PRIMARY_RUNTIME_DIR="$PWD/primary-runtime"
export DSH_DESKTOP_PNPM_ENTRY="$DSH_DESKTOP_PRIMARY_RUNTIME_DIR/dependencies/pnpm/bin/pnpm.mjs"
export DEVDSH_EXTENSIONS="$PWD/local-dev"
target=$(cat platform.txt)
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) host=linux-x64 ;;
  Darwin-arm64) host=darwin-arm64 ;;
  Darwin-x86_64) host=darwin-x64 ;;
  *) echo "Unsupported system. This download is for $target." >&2; exit 1 ;;
esac
if [[ $host != "$target" ]]; then
  echo "This archive is for $target. Download the $host build." >&2
  exit 1
fi
node="$DSH_DESKTOP_PRIMARY_RUNTIME_DIR/dependencies/node/bin/node"
export PATH="${node%/*}:$DEVDSH_EXTENSIONS/node_modules/.bin:$PWD/node_modules/@vscode/ripgrep-$target/bin:$PATH"
case "${0##*/}" in
  DevDSH-Web*)
    export DSH_HOME="${DSH_HOME:-$DEVDSH_DATA_ROOT/home}"
    "$node" local-dev/prepare.mjs
    exec "$node" node_modules/@deepseek-ai/dsh/lib/bin.js web --patch "$DSH_HOME/profiles/web/devdsh.patch.yml" --no-open "$@"
    ;;
  DevDSH-Desktop*)
    export DEVDSH_DESKTOP_ROOT="${DEVDSH_DESKTOP_ROOT:-$DEVDSH_DATA_ROOT/desktop}"
    export DSH_HOME="$DEVDSH_DESKTOP_ROOT/home"
    export DEVDSH_ATLASSIAN_PORT="${DEVDSH_ATLASSIAN_PORT:-3335}"
    export DSH_DESKTOP_OPEN_DEVTOOLS=0
    unset ELECTRON_RUN_AS_NODE
    "$node" local-dev/prepare.mjs --desktop
    electron="$PWD/electron/electron"
    if [[ $host == darwin-* ]]; then electron="$PWD/electron/Electron.app/Contents/MacOS/Electron"; fi
    exec "$electron" "--user-data-dir=$DEVDSH_DESKTOP_ROOT/browser" "$PWD/app" "$@"
    ;;
  *) echo "Use DevDSH-Web or DevDSH-Desktop." >&2; exit 1 ;;
esac
