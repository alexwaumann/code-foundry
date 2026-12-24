# The tour's player and captures

- `website/` is published as it is by `.github/workflows/pages.yml` when it changes on main. Everything in
  it is public: keep drafts, raw captures and review files outside. Use relative URLs, because the page
  runs under the repository's prefix.
- In `website/tour.js` each step gives its capture, duration in milliseconds, accessible description and
  optional click destination. `notes` puts a cue beside a control. Rectangles and click targets use the
  app's 1280 × 800 coordinates, and the buttons in `website/index.html` set the playback order.
- Each entry of `reveals` gives a rectangle, a start and a duration in milliseconds, whether it reveals
  rows instead of characters, and the offsets between glyphs or lines in the 2× image. The text is
  WebKit's own rendering: hide the cues and compare the settled frame with the original.
- `activity` rectangles are the app's working indicators. A `-motion.webp` strip has 36 rows at six
  frames per second, each with those rectangles side by side at 2×, 20 CSS pixels high.
- A capture without loss can still have a misplaced target, above all where Thread Info and the worker
  card list the same workers in opposite orders.
- After a change of geometry alone, run `verify` again on the same PNGs. `verify --story` takes the order
  and the list of captures from the working tree, for a change of the story that was asked for.
- With Reduce Motion the tour starts as a paused poster, and Play opts into motion for that visit. A
  frame that is not decoded holds the clock, so a slow response skips nothing. `verify` checks both.
- The two images of the header are one picture, cut by `object-position` in `website/style.css`.
