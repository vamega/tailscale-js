#!/usr/bin/env bash
# Build the pinned release from a checkout of the native fork.
set -euo pipefail
if [[ $# != 2 && ( $# != 3 || ${3:-} != --test ) ]]; then
  echo "Usage: bash scripts/build-libtailscale.sh LIBTAILSCALE_CHECKOUT OUTPUT_DIR [--test]" >&2
  exit 2
fi
root=$(cd "$(dirname "$0")/.." && pwd -P)
platform=$(go env GOHOSTOS)
case "$platform" in
  linux) ext=so ;;
  darwin) ext=dylib ;;
  *) echo "Unsupported build host: $platform" >&2; exit 1 ;;
esac
if [[ $(go env GOOS) != "$platform" || $(go env GOARCH) != "$(go env GOHOSTARCH)" ]]; then
  echo "Build the release on its target OS and architecture." >&2
  exit 1
fi
revision=$(git -C "$1" rev-parse HEAD)
runtime=$(command -v node || command -v bun) || { echo "Node or Bun is required to read the release lockfile" >&2; exit 1; }
pinned=$("$runtime" -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).nodes.libtailscale.locked.rev' "$root/nix/flake.lock")
if [[ "$revision" != "$pinned" ]]; then
  echo "Expected libtailscale $pinned, found $revision in $1" >&2
  exit 1
fi
mkdir -p "$2"
out=$(cd "$2" && pwd -P)
work=$(mktemp -d "$out/.libtailscale-build.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
# Ignore uncommitted files and stale build products; keep the checkout untouched.
git -C "$1" archive "$revision" | tar -xf - -C "$work"
(
  cd "$work"
  # This exported source has no .git metadata; an enclosing repository
  # (for example the JS checkout) does not describe this binary.
  export GOFLAGS="${GOFLAGS:+$GOFLAGS }-buildvcs=false"
  make shared
  if [[ ${3:-} = --test ]]; then
    unset TS_AUTHKEY TS_AUTH_KEY
    TS_NO_LOGS_NO_SUPPORT=true go test -count=1 -timeout=5m .
  fi
)
# Upstream also names its Darwin shared library libtailscale.so.
mv -f "$work/tailscale.h" "$out/tailscale.h"
mv -f "$work/LICENSE" "$out/LICENSE"
mv -f "$work/libtailscale.so" "$out/libtailscale.$ext"
