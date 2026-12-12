# Code Foundry website

[The product tour](https://alexwaumann.github.io/code-foundry/) runs from [website/](../../website/). Open [index.html](../../website/index.html) directly to try it. Use relative asset URLs so the page also works under the repository prefix on GitHub Pages.

The repository's Pages source is GitHub Actions. [Publish website](../../.github/workflows/pages.yml) packages only `website/` when a change to that folder or the workflow reaches `main`. To redeploy the current site, run the workflow manually on `main`. Everything under `website/` is public. Keep design drafts, videos and offline exports outside it.

The tour shows the real app in WebKit with a local mock daemon and fictional projects, threads, pull requests and checks. Clicking a permission button only advances the tour. The install buttons copy the commands from the [README](../../README.md#install).

The optional last step in Get started copies the [Code Foundry plugin registry](https://github.com/alexwaumann/code-foundry-plugins) URL. Only the user can change `plugins.registries`, so point visitors to Settings → Plugins → ⋯ → Registries. A thread cannot add a registry.

The header uses the same foundry image twice. Each side keeps its original proportions with `object-fit: cover`. If the artwork changes, adjust the two `object-position` values in [style.css](../../website/style.css) to keep the wheel and ladle in view.

## Refreshing the tour

Ask for “Refresh the product tour against the latest main” or use [refresh-product-tour](../../.claude/skills/refresh-product-tour/SKILL.md). Codex and Claude share one repo skill. It builds the fetched commit in a temporary directory, seeds a private mock, then captures the real WebKit frontend at 1280 × 800 and 2×. The dashboard is a [custom page](../../.claude/skills/refresh-product-tour/scripts/rollout.html) that subscribes to mock GitHub data through the app's page bridge.

Run capture again after a fixture change. For geometry changes, rerun verification against the same PNGs. The review images mark targets in cyan, text reveals in magenta and activity regions in green. Check the measured control bounds and inspect every cue. A lossless capture can still have a misplaced target, especially where Thread Info and the worker card sort the same people differently. Keep all raw, diagnostic and review files outside `website/`.

The four buttons in [index.html](../../website/index.html) set the playback order. In [tour.js](../../website/tour.js), each step gives the capture name, duration in milliseconds, accessible description and optional click destination. The `notes` table puts a short cue beside the relevant control. Its rectangles and the click targets use the original 1280 × 800 app coordinates.

Keep the app pixels intact. The player slides panes cropped from the captures and reveals text already rendered by WebKit. When replacing a capture, check the divider, scroll distance and any `reveals` entries. Each reveal specifies a rectangle, start time and duration in milliseconds, whether to reveal rows instead of characters, and offsets between glyphs or lines in the 2× image. Hide cues and compare the settled frame with the original.

The `activity` rectangles describe the app's working indicators. Each `-motion.webp` strip has 36 rows sampled at six frames per second. Each row contains those rectangles side by side at 2×, each 20 CSS pixels high.

Check the tour at desktop and phone widths. Play through a loop, seek and resume during a working step, and check all three copy buttons. Keep all demo data fictional.
