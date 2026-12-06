#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
headers=${NODE_INCLUDE_DIR:-$(node -p 'require("node:path").resolve(require("node:fs").realpathSync(process.execPath), "../../include/node")')}
"${CC:-cc}" -O2 -Wall -Wextra -Werror -fPIC -shared -I"$headers" test/signals/onstack.c -o "$build/onstack.node"
node --require ./test/signals/preload.cjs test/signals/verify.mjs "$build/onstack.node"
node --require ./test/signals/preload.cjs --test test/native.test.mjs
