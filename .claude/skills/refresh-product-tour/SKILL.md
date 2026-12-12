---
name: refresh-product-tour
description: Refresh the Code Foundry GitHub Pages product tour against the latest main UI, recapture its WebKit walkthroughs, and realign in-app cues, animation crops and click targets. Use for the existing website tour, not the first-launch tutorial.
---

# Refresh the product tour

Run from the repository root on macOS with Node, Bun and `cwebp` (Homebrew `webp`). Keep this a visual refresh. The approved order is **Lead a team → PR dashboard → Build a plugin → Fix a PR → Search threads**. Preserve the Activity workspace, prompts, worker branches, PR numbers, CSV diff sample, permission interlude, search citations, timing, cues and navigation. Leave the hero, installation steps, registry and footer alone.

## Capture

1. Run `S=.claude/skills/refresh-product-tour/scripts` and `"$S/prepare.sh"`. Set `RUN` to its printed directory. It builds a disposable archive of the fetched `origin/main`, records the SHA in `$RUN/revision`, and installs the pinned WebKit. Use a clean change branch based on that revision. Preserve unrelated work.
2. Run `"$S/run.sh" "$RUN" capture`. It drives the actual GUI at 1280 × 800, 2×, with a private mock daemon and fictional data. Keep screenshots and logs outside the repo. To retry one flow, append `lead`, `board`, `plugin`, `checks` or `search`. A failed take leaves diagnostics in `$RUN/raw/failure.*`. Fix a broken fixture or selector against the current app, then recapture. If the product no longer supports a step, report the exact conflict for review. Never silently replace a step or paint over the UI.
3. Run `"$S/run.sh" "$RUN" verify`. This stages lossless WebPs and six motion strips in `$RUN/candidate`, using the working tree's `website/tour.js`. It compares the story with the fetched page, checks the settled player against the raw app PNGs, and exercises playback on desktop and phone. No command writes to the published site.

## Review and realign

Compare each marked screenshot in `$RUN/review` to its original in `$RUN/website/captures`. Check the two optional web-worker views as well as the automatic sequence. The final search summary reuses the answer image.

Resolve every warning in `review/alignment.json` before publishing. It flags motion regions that stayed still and missed centers for controls the script could identify. Use `raw/<step>.jsonl` for measured labels and [x, y, width, height] in app coordinates. Check the other targets visually. The worker card and Thread Info can list the same workers in opposite orders.

- In `website/tour.js`, fit cyan `controls` boxes to their actions, the cue outline in `notes` to its subject, and pointer destinations in `waypoints` and `tours` to the clicks. Use 1280 × 800 CSS coordinates. Check each pane divider and transcript scroll distance in `present`.
- Inspect magenta `reveals` for shifted lines or cut glyphs. Measure stops in **2× pixels** from the start of the rectangle. Check the sample scanline above each rectangle. Align green `activity` boxes with the actual timers and spinners. See [capture notes](../../../docs/notes/github-pages.md#refreshing-the-tour).
- Re-run `verify` after edits. Open `$RUN/candidate/index.html` and watch transitions, try alternate click paths and check the dashboard filter, CSV sample and ID switch, permission popup and citations. A passing script still needs this visual pass.

## Land

Only after a successful capture, verification and visual review, copy the reviewed `.webp` files from `$RUN/candidate/captures` into `website/captures`. Keep `tour.js` edits limited to needed alignment. Avoid churn solely from timers, clocks or animation phase. If nothing relevant changed, report the checked SHA and stop. Fetch again before handoff and repeat if the app or tour changed upstream.

Follow [repo PR instructions](../../../CLAUDE.md#pull-requests) within the user's scope. Include the source revision and before/after desktop and phone screenshots (`review/website-*.png`, `review/candidate-*.png`). State any remaining differences. Keep the scratch data out of git.
