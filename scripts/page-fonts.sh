#!/usr/bin/env bash
# Makes the code font that plugin pages load (gui/frontend/src/pagelib/fonts) from the app's
# own (gui/frontend/public/fonts): the same outlines, metrics and ligatures as WOFF2, without
# the 10,000 icons a terminal prompt uses, so 77 KB a weight and not 2.6 MB. Run it by hand
# when the app's font changes, then `make pagelib`, and commit both. Needs uv.
#
# The font's own copyright and licence (SIL OFL 1.1) stay in its name table, and are in
# scripts/THIRD-PARTY-NOTICES.txt.
set -euo pipefail
cd "$(dirname "$0")/.."

for weight in Regular Bold; do
  # All but the private use areas, where the icons are.
  uvx --from 'fonttools[woff]==4.60.1' pyftsubset "gui/frontend/public/fonts/JetBrainsMonoNerdFontMono-$weight.ttf" \
    --unicodes='U+0000-DFFF,U+F900-FFFF' --layout-features='*' --name-IDs='*' --no-recalc-timestamp --flavor=woff2 \
    --output-file="gui/frontend/src/pagelib/fonts/jetbrains-mono-$(echo "$weight" | tr '[:upper:]' '[:lower:]').woff2"
done
ls -l gui/frontend/src/pagelib/fonts
