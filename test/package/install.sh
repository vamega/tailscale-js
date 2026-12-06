#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$root"
npm pack --dry-run --ignore-scripts --json | node --input-type=module -e '
  import assert from "node:assert/strict"
  import { readFileSync } from "node:fs"
  const paths = JSON.parse(readFileSync(0, "utf8"))[0].files.map(file => file.path)
  assert.ok(paths.includes("native/addon.cc"))
  assert.ok(!paths.some(path => /\.(node|so|dylib)$/.test(path)), "default npm pack must stay source-only")
'
archive=$(node tools/pack-native.mjs "$work")
unset TAILSCALE_JS_ADDON_PATH LIBTAILSCALE_PATH LIBTAILSCALE_SO_PATH
cat > "$work/smoke.mjs" <<'EOF'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import Tailscale, { TailscaleNode, serve, funnel } from 'tailscale-js'
assert.equal(Tailscale.serve, serve)
assert.equal(Tailscale.funnel, funnel)
const root = new URL('./node_modules/tailscale-js/', import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('package.json', root)))
const file = process.platform === 'darwin' ? 'build/libtailscale.dylib' : 'build/libtailscale.so'
assert.equal(createHash('sha256').update(readFileSync(new URL(file, root))).digest('hex'), pkg.tailscaleNative.libtailscaleSha256)
assert.ok(readFileSync(new URL('licenses/libtailscale.txt', root)).length)
await new TailscaleNode({ logFD: -1 }).close()
EOF
for installer in npm bun; do
  mkdir "$work/$installer"
  cd "$work/$installer"
  printf '{"name":"offline-consumer","private":true,"type":"module"}\n' > package.json
  cp "$work/smoke.mjs" .
  if [[ $installer == npm ]]; then
    npm install --offline --no-audit --no-fund --ignore-scripts "$archive"
  else
    bun add --offline --ignore-scripts "$archive"
  fi
  node smoke.mjs
  bun smoke.mjs
done

# TypeScript must find the declarations through the installed package's exports.
cd "$work/npm"
cp "$root"/test/package/{node,bun}.mts .
tsc=("$root/node_modules/.bin/tsc" --noEmit --strict --target esnext --module nodenext)
"${tsc[@]}" --types node --typeRoots "$root/node_modules/@types" node.mts
# bun-types 1.4.4 has ambient errors even for an empty module with these
# @types/node declarations. Check the consumer's inferred routes and options.
"${tsc[@]}" --skipLibCheck --customConditions bun --types bun-types --typeRoots "$root/node_modules" bun.mts
