#!/usr/bin/env bash
# Run in this project's Nix devshell. Prints the built library's store path.
set -euo pipefail
if [[ $# != 2 || ! $2 =~ ^[0-9a-f]{40}$ ]]; then
  echo "Usage: bash nix/build-candidate.sh LIBTAILSCALE_CHECKOUT FULL_COMMIT_SHA" >&2
  exit 2
fi
checkout=$(realpath "$1")
revision=$2
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Archive the named commit, even if the checkout has other local changes.
git -C "$checkout" archive "$revision" | tar -x -C "$work"
(
  cd "$work"
  # Exercise the Go compiler shipped by the release shell. If upstream
  # requires a newer compiler, Go reports both versions and CI fails.
  export GOTOOLCHAIN=local GOWORK=off
  go mod vendor
)
for file in go.mod go.sum; do
  git -C "$checkout" show "$revision:$file" | cmp - "$work/$file"
done
vendor_hash=$(nix hash path "$work/vendor")
echo "Candidate vendorHash: $vendor_hash" >&2

# The candidate sources already contain the verified module tree. Nix
# builds them offline with the same package recipe and tests as the pin.
nix build --no-link --print-out-paths --file ./candidate.nix \
  --argstr source "$work" --argstr revision "$revision"
