#!/bin/bash
# Invoke from the repository. All output goes to prepare.sh's archive directory.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
scripts=$(cd "$(dirname "$0")" && pwd -P)
run=$(cd "${1:?usage: run.sh RUN_DIR capture [lead|board|plugin|checks|search]... or run.sh RUN_DIR verify}" && pwd -P)
shift
[[ -f "$run/revision" && ! -e "$run/.git" && -d "$run/gui/frontend/dist-e2e" ]] || { echo 'Expected the directory printed by prepare.sh' >&2; exit 1; }
cd "$run/gui/frontend"
case "${1:-}" in
  capture)
    shift
    for flow in "$@"; do
      case "$flow" in lead|board|plugin|checks|search) ;; *) echo "Unknown flow: $flow" >&2; exit 1 ;; esac
    done
    cp "$scripts"/{capture.mjs,scenes.mjs,rollout.html,plugin.mjs} .
    cp -R "$scripts/csv-diff" .
    ./node_modules/.bin/tsx capture.mjs "$run/raw" "$@"
    ;;
  verify)
    cp "$scripts/verify.mjs" .
    node verify.mjs "$run" "$root/website" "${@:2}"
    ;;
  *) echo 'Expected capture or verify' >&2; exit 1 ;;
esac
