# Fuzz 2026-12-04: git-pr-polish (group T)

Eight small GUI fixes from the fuzz pass. Each has a vitest test that fails without it.

## Decisions

- **T1 PR diff filter.** One `query` state in `PrDiffView`'s `Loaded`, shared by the rail and
  the files control, so they agree when the layout switches. Local state, not a tab param: a
  keystroke must not write the layout. `Loaded` is keyed by the pull request, so another PR
  starts with an empty filter.
- **T2 conflicts during an operation.** Still one git state row (the card's rule). The
  conflicts row names the operation ("Rebase conflicts", "Merge conflicts"; plain "Conflicts"
  for a stash pop) and its meta leads with the step: "1/3 · 2 files". The priority changed:
  an operation in progress now beats a diverged upstream, so Fix is never offered in the
  middle of a merge (during a rebase HEAD is detached and has no upstream anyway).
- **T3 cut changes list.** The daemon cuts a checkout's list at 2000 files and sets
  `filesTruncated`. The card's Changes row reads "2000+ files" and drops the line counts,
  which are the cut list's sums. With several projects, the top row drops its line counts
  when any member is cut, and that member's sub-row reads "2000+". The flag goes into the
  selector's per-member string, so the selector stays a narrow string.
- **T4 grace period.** `leftoverReason` shows the daemon's `cleanupReason` in place of
  "clean · merged" when a managed worktree is clean and landed but not `mergedClean`. In
  practice that is the ten-minute grace for a fresh worktree. The GUI does not judge the time
  itself.
- **T5 same-named projects.** `lib/projectNames.ts` `nameHint`: the shortest end of the path,
  at least parent and folder, that no other project of that name (case-insensitive) shares.
  It is computed over all projects, not the filtered rows, so the hint stays put while
  filtering. Workspace member lists are out of scope.
- **T6 cut file header.** `linesLabel`: "first N lines" for a read that stopped early, "last N
  lines" for a tail read. The File tab header and the log and terminal-output previews use it.
- **T7 keybinding messages.** The daemon keeps its id-based sentences, because the CLI and
  settings.toml use ids. `keybindingMessage` in `components/settings/model.ts` reads them
  back as glyphs and command titles. The titles come from the settings schema's keybinding
  fields, and an unknown id stays as it is. Applied in `useSettingField`, before "In the
  file: " is added. The Go tests that pin the sentences now say the GUI reads them.
- **T8 wrap on a very long line.** See the timings below. `WRAP_MAX_LINE` is 50,000, not the
  plan's 10,000: lines up to 65,000 characters wrap in under 10 ms, so 10,000 would turn wrap
  off on files that wrap fine. The toggle uses `aria-disabled` rather than `disabled`,
  because a disabled button takes no pointer events and its tooltip, which gives the reason,
  would never open. Diff views are not covered.

## T8 timings

Measured in the mock drive (headless WebKit, 1280×800, machine load around 25). The figure is
the longest main-thread stall in the 6 s after `setWrap(true)`, taken with a 10 ms interval:

| File (one line, then "end") | Stall |
| --- | --- |
| 244,000 × "x" (no break opportunity) | 13,280 ms |
| 150,000 × "x" | 6,277 ms |
| 100,000 × "x" | 2,579 ms |
| 70,000 × "x" | 363 ms |
| 65,000 × "x" and below (5k, 10k, 20k, 50k) | ≤ 11 ms |
| 244 KB with spaces and punctuation | 115 ms |
| 240 KB minified JS | 19 ms |
| 244 KB one-line JSON | 11 ms |

The cost jumps above 65,536 characters, which looks like a WebKit limit on text runs, and
it comes from wrapping a run with no break opportunity. Highlighting is not the cause: the
.txt files are plain text. With the guard, the 244 KB file's toggle stalls for 8 ms.

## Gotchas

- `FileTab.test.tsx` mocks `CodeFile`, so the `overflow` choice is tested in
  `components/code/CodeFile.test.tsx` with the library's `File` stubbed.
- The mock has no control for a conflicted operation or a cut list. The PR's screenshots set
  those through `useProjectsStore` and `worktreeDetailResource.store` in the drive.
