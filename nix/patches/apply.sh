#!/usr/bin/env bash
# Run in a fresh upstream source tree. Nix and the standalone source builder
# use this same, ordered series.
set -euo pipefail
export LC_ALL=C
if [[ $# != 2 || ( $2 != linux && $2 != darwin ) ]]; then
  echo "Usage: bash apply.sh UPSTREAM_SHA linux|darwin" >&2
  exit 2
fi
patches=$(cd "$(dirname "$0")" && pwd -P)
read -r base < "$patches/base-revision"
if [[ "$1" != "$base" ]]; then
  echo "The release patches target $base; selected libtailscale revision is $1" >&2
  exit 1
fi
patch -f -F 0 -p1 < "$patches/common/connection-cleanup.patch"
patch -f -F 0 -p1 < "$patches/common/connection-allocation.patch"
if [[ "$2" == darwin ]]; then
  patch -f -F 0 -p1 < "$patches/darwin/queued-listeners.patch"
  patch -f -F 0 -p1 < "$patches/darwin/bridge-nonblocking.patch"
fi
