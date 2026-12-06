#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
headers=${NODE_INCLUDE_DIR:-$(node -p 'require("node:path").resolve(require("node:fs").realpathSync(process.execPath), "../../include/node")')}
"${CC:-cc}" -O2 -Wall -Wextra -Werror -fPIC -shared -I"$headers" test/signals/onstack.c -o "$build/onstack.node"
for mode in main existing-child reaped-child existing-listener unprepared foreign ignored preexisting-library; do
  node test/signals/verify.mjs "$build/onstack.node" "$mode"
done
node --import=tailscale-js/preload test/signals/verify.mjs "$build/onstack.node" prepared
