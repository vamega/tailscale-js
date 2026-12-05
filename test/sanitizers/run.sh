#!/usr/bin/env bash
# GCC on Linux. Supply headers, a compatible libtailscale, and tstestcontrol
# from the devshell or CI. Build a private addon for each sanitizer runtime.
set -euo pipefail
cd "$(dirname "$0")/../.."
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
cxx=${CXX:-g++}
headers=${NODE_INCLUDE_DIR:-$(node -p "require('path').resolve(require('fs').realpathSync(process.execPath), '../../include/node')")}
flags=(-std=c++17 -O1 -g -fno-omit-frame-pointer -fno-sanitize-recover=all
       -fPIC -shared -pthread -I "$headers" -I "${LIBTAILSCALE_INCLUDE_DIR:?set the path to tailscale.h}")
tests=(./test/native.test.mjs ./test/worker.test.mjs ./test/descriptor-pressure.test.mjs)
export TAILSCALE_JS_ADDON_PATH="$build/tailscale.node"
export LC_ALL=C TS_NO_LOGS_NO_SUPPORT=true
unset TS_AUTHKEY TS_AUTH_KEY

# Bun's custom stack switching currently trips GCC ASan's internal
# PlatformUnpoisonStacks check. The Bun run exercises the same suite with
# UBSan while Node covers the shared addon under ASan, LSan, and UBSan.
case "${1:-node}" in
  node)
    "$cxx" "${flags[@]}" -fsanitize=address,undefined native/addon.cc -o "$TAILSCALE_JS_ADDON_PATH" -ldl
    "$cxx" "${flags[@]}" -fsanitize=address test/sanitizers/leak-canary.cc -o "$build/canary.node"
    asan=$("$cxx" -print-file-name=libasan.so)
    if [[ ! -f "$asan" ]]; then echo 'GCC libasan.so is required' >&2; exit 1; fi
    # Override sanitizer settings so a developer's suppressions, or a CI
    # environment disabling leak checks, cannot silently produce a green run.
    sanitized=(env "LD_PRELOAD=$asan" ASAN_OPTIONS=detect_leaks=1:halt_on_error=1
               LSAN_OPTIONS=exitcode=23 UBSAN_OPTIONS=halt_on_error=1:print_stacktrace=1)
    status=0
    "${sanitized[@]}" node -e 'require(process.argv[1])' "$build/canary.node" >"$build/canary.log" 2>&1 || status=$?
    if [[ "$status" != 23 ]] || ! grep -q 'Direct leak of 73 byte(s)' "$build/canary.log"; then
      cat "$build/canary.log" >&2
      echo "LeakSanitizer positive control failed (exit $status)" >&2
      exit 1
    fi
    "${sanitized[@]}" node --test "${tests[@]}"
    ;;
  bun)
    "$cxx" "${flags[@]}" -fsanitize=undefined native/addon.cc -o "$TAILSCALE_JS_ADDON_PATH" -ldl
    UBSAN_OPTIONS=halt_on_error=1:print_stacktrace=1 bun test "${tests[@]}"
    ;;
  *) echo 'usage: bash test/sanitizers/run.sh [node|bun]' >&2; exit 2 ;;
esac
