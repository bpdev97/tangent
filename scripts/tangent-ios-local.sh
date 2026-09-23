#!/bin/bash
# Compile a personal IPA on the Mac. Never upload or submit it here.
set -euo pipefail
cd "$(dirname "$0")/../apps/mobile"
output="${1:?Supply an absolute output path ending in .ipa}"
[[ "$output" == /*.ipa && ! -e "$output" ]] || { echo "Choose a new absolute .ipa path" >&2; exit 2; }
[[ -z "$(git status --porcelain)" ]] || { echo "Build a clean commit" >&2; exit 2; }
exec eas build --platform ios --profile personal --local --non-interactive --output "$output"
