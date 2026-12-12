# Plugin starters and visual review

`plugin new` keeps the existing defaults. Without flags it creates the Go
example. With `--frontend` it creates Pulse. The named templates are
`minimal`, `pulse` and `checklist`. Both frontend templates ship the SDK
types, an optional TypeScript check and a README with commands that use
the generated name. Only the executable starter fetches a Go module.

Checklist is a standalone HTML example with no permissions. It uses native
controls, CSS theme variables and saved preferences. Pulse demonstrates
React, host UI components, events, sortable rows and a separate linked
thread view. Each surface chooses its own scope. The host accepts an
author's own styles.

## Visual review

`plugin surface NAME SURFACE --design DIR` writes into a new local directory.
It uses the [surface renderer](plugin-page-shots.md) four times. The
reference widths are 320 and 840 CSS pixels and the height is 720. The
offscreen renderer reads the default light and dark themes directly from
the catalog. It leaves the user's theme settings and published colors alone.
The usual `--shot` still uses the published theme and accepts custom sizes.

For each capture, `report.json` records the file, rendered scheme, viewport,
view version, content height and horizontal overflow. The host measures
the shell and the page client measures the isolated document. A missing or
mismatched scheme fails the check even if an older app returned a valid
PNG. The CLI removes its own partial files on errors. It never reuses an
existing directory.

A check uses the same instance with the initial view version as a lower
bound. A new mount can increment the version, and events can change between
renders. Compare stable data for reproducible results. Overflow is a signal
for review. The measurements cannot detect all clipping, focus problems or
contrast issues. The authoring skill covers manual checks for these.

## Verification

Generated both frontend templates with the CLI on a scratch home, type
checked them and ran them in the macOS app. Verified the standalone
checklist retained two checked items across reload, and a long thread
title wrapped in the linked Pulse view. A 520 px fixture reported 200 px
of overflow at 320 and zero at 840 in both schemes. A regular light shot
after a dark design capture matched the light PNG. Tested an older host
response, a failed second capture, mixed flags, existing output directories
and single-value JSON output.
