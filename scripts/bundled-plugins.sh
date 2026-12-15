#!/bin/bash
# Build each TypeScript plugin as an editable copy, with only the public declarations.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
ln -s "$PWD/gui/frontend/node_modules" "$tmp/node_modules"
for dir in plugins/bundled/*; do
  [[ -f "$dir/tsconfig.json" ]] || continue
  out="$tmp/${dir##*/}"
  mkdir -p "$out"
  cp -R "$dir/src" "$dir/tsconfig.json" internal/pagelib/dist/sdk.d.ts "$out/"
  gui/frontend/node_modules/.bin/tsc -p "$out"
  if [[ "${1:-}" == --write ]]; then
    mkdir -p "$dir/ui/lib"
    cp -R "$out/ui/lib/." "$dir/ui/lib/"
  fi
  diff -qr "$dir/ui/lib" "$out/ui/lib" || {
    echo "Run bash scripts/bundled-plugins.sh --write and remove obsolete modules in $dir/ui/lib" >&2
    exit 1
  }
  # Libraries it ships as they are, each the one the app has installed: "<file in ui/vendor> <file in node_modules>".
  if [[ -f "$dir/vendor.txt" ]]; then
    while read -r file from; do
      if [[ "${1:-}" == --write ]]; then
        mkdir -p "$dir/ui/vendor"
        cp "gui/frontend/node_modules/$from" "$dir/ui/vendor/$file"
      fi
      cmp "gui/frontend/node_modules/$from" "$dir/ui/vendor/$file" || {
        echo "Run bash scripts/bundled-plugins.sh --write: $dir/ui/vendor/$file is another version" >&2
        exit 1
      }
    done < "$dir/vendor.txt"
  fi
  if [[ -d "$dir/test" ]]; then (cd "$dir" && bun test); fi
done
