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
export LC_ALL=C TS_NO_LOGS_NO_SUPPORT=true TAILSCALE_JS_TEST_SANITIZERS=1
unset TS_AUTHKEY TS_AUTH_KEY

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
    # Qualify the host separately. Some official Node releases retain an OpenSSL
    # startup allocation even in an empty process. Keep the addon run unsuppressed.
    if ! "${sanitized[@]}" node -e '' >"$build/host.log" 2>&1; then
      cat "$build/host.log" >&2
      echo 'Empty Node sanitizer control failed. CI uses the official Node 22.0.0 build for this check.' >&2
      exit 1
    fi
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
    # ASan's no-return instrumentation encounters Bun's unaligned alternate
    # signal stack when a C++ exception is thrown. Cover all error paths here.
    "$cxx" "${flags[@]}" -fsanitize=undefined native/addon.cc -o "$TAILSCALE_JS_ADDON_PATH" -ldl
    UBSAN_OPTIONS=halt_on_error=1:print_stacktrace=1 bun test "${tests[@]}"
    ;;
  bun-memory)
    "$cxx" "${flags[@]}" -fsanitize=address,undefined native/addon.cc -o "$TAILSCALE_JS_ADDON_PATH" -ldl
    for source in address-canary leak-canary bun-checkpoint; do
      "$cxx" "${flags[@]}" -fsanitize=address "test/sanitizers/$source.cc" -o "$build/$source.node"
    done
    asan=$("$cxx" -print-file-name=libasan.so)
    if [[ ! -f "$asan" ]]; then echo 'GCC libasan.so is required' >&2; exit 1; fi
    sanitized=(env "LD_PRELOAD=$asan" DO_NOT_TRACK=1
               ASAN_OPTIONS=detect_leaks=1:leak_check_at_exit=0:halt_on_error=1
               LSAN_OPTIONS=exitcode=23 UBSAN_OPTIONS=halt_on_error=1:print_stacktrace=1)
    for source in address-canary leak-canary; do
      status=0
      "${sanitized[@]}" bun -e 'require(process.argv[1]); require(process.argv[2])()' \
        "$build/$source.node" "$build/bun-checkpoint.node" >"$build/$source.log" 2>&1 || status=$?
      pattern='AddressSanitizer: heap-buffer-overflow'
      if [[ $source == leak-canary ]]; then pattern='Direct leak of 73 byte(s)'; fi
      if [[ $status -eq 0 ]] || ! grep -Fq "$pattern" "$build/$source.log"; then
        cat "$build/$source.log" >&2
        echo "Bun $source positive control failed (exit $status)" >&2
        exit 1
      fi
    done
    timeout 120s "${sanitized[@]}" bun test --test-name-pattern 'real peers exchange binary streams' ./test/native.test.mjs
    timeout 90s "${sanitized[@]}" bun test/sanitizers/bun-workers.mjs "$build/bun-checkpoint.node"
    ;;
  *) echo 'usage: bash test/sanitizers/run.sh [node|bun|bun-memory]' >&2; exit 2 ;;
esac
