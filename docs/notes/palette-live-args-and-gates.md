# Palette: live pick lists and layout gates

A fuzz pass found four palette rows that could only fail or mislead. Fixed in one PR.

## Switch Space and Delete Theme ask which one

`space.switch` takes `space` or `--index`, and `theme.delete` takes `theme` or `--file`: each
"one of", so neither arg is required and `promptedArgs` asked for nothing. The row had no
chevron and ran bare, and the daemon refused with CLI wording ("name a space, or its place
with --index").

- `palette/liveArgs.ts` is a registry of optional args the palette asks for anyway, with a pick
  list read from the stores when the prompt step opens (once; a space added meanwhile shows on
  the next opening). Switch Space: every space but the current, bar order, value the space id
  (names may repeat), label the name, hint its bar place (the ctrl+cmd+N number). Delete Theme:
  the user's own themes, value the id, hint the scheme; a file that did not load is left to the
  Themes page.
- `promptedArgs` also keeps the arg the registry names, which gives the row its chevron and
  makes `startCommand` open the prompt. `args.ts` reads no store: it only looks up the arg name.
- The palette renders a live list with the label as a cmdk keyword (typing a name filters) and
  the hint as a right-aligned caption. The value still goes through `validateArg`.
- After a theme is picked, the daemon's own confirmation asks as before.
- Not a proto flag (`ArgSpec.ask`): the choices come from frontend stores anyway, so the flag
  would add a field for two commands. Not `NoPalette` on `theme.delete`: that removes a command
  users can see and bind (`user-themes.md`).

## Commands hidden when there is nothing to act on

`inPalette` gained two lines:

- `hasLiveChoices`: Switch Space is hidden with one space, Delete Theme with no user theme.
- `shell/paletteGates.ts` `layoutAllows`: Remove Space only with two or more spaces; Split Pane
  only when the focused pane has two or more tabs (the daemon refuses one tab: "nothing to split
  off"). Under Threads open as Panes/Single a thread pane has one tab, so Split Pane is not
  listed there; correct, it could only fail.
- Both are skipped while the layout store has not loaded (nothing is known yet). Component tests
  that never seed the layout keep listing these rows.
- Chords are untouched (`isStartable`): a user chord on Split Pane still reaches the daemon's
  refusal. No daemon `When`: `When` sees only the Context, the GUI refetches its list on context
  changes, not layout changes, and an explicit `--pane` call must keep reaching Run.

## Remove Space on the last space

`space.remove`'s `ConfirmIf` returned true on any `removal` error, so a call Run would refuse
asked first, and the static template rendered the absent arg: "Remove space (none)?". It now
asks only when the removal can run and has tabs or threads; anything else is refused at once
with Run's own error, for the palette, a chord and the CLI alike. The last-space error names the
space: `"Main" is the last space: it cannot be removed` (still `FailedPrecondition`).

The palette's Remove Space keeps the daemon's plain confirmation (`shell-15-spaces.md`); it
does not open the Remove space dialog. The unsaved File-tab guard for that path is a separate
change.
