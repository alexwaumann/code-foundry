# App keys while a dialog, toast or overlay is up

A fuzz pass found the window's keys acting where something else on screen had a better claim
on them. Six fixes, all in the frontend.

## A dialog on top (keys/bindings.ts `modalKey`)

`lib/modalFocus.ts` `topModal()` is the last `[data-slot="dialog-content"][data-state="open"]`
in document order (portals append as they open; a closing dialog is `closed`). Every dialog in
the app is `components/ui/dialog.tsx`, so this one selector covers them; `keys/jumpHold.ts`
uses it too.

With a dialog other than the palette on top, `handleKeyDown` hands the key to `modalKey` and
stops. It runs only:

- zoom, over any dialog;
- cmd+k, over a page modal: a sheet (`data-size="sheet"`: Settings, Themes, Usage, a Needs you
  popup) or Help;
- `dictation.toggle` and `composer.history`, over any dialog (they act on the focused field);
- over a page modal also `view.settings`, `view.usage`, `view.help`, `view.back`, `search.open`,
  `thread.needs.next` and `terminal.new`. The last is not in the lead's plan: cmd+t under a sheet
  opening a terminal that closes the sheet is recorded in `settings-sheet.md` and covered by
  `e2e/usage-sheet.spec.ts`, and it acts on nothing destructive.

From a text field a chord still has to be one a field yields (`terminalYieldable`, not an
editing chord); from anything else, a bare key never fires (`chordFires`: not in content).
Everything else is left unprevented for the dialog. So the Needs you popup's composer no longer
runs cmd+w, cmd+shift+a, cmd+shift+s, cmd+r or cmd+j: they acted on the thread behind it.

Behind the open palette, only cmd+k (it closes it) and zoom run from the view actions; cmd+b
and ctrl+cmd+1..9 changed the window under it.

Narrows `settings-sheet.md`: the panel chords no longer act under Settings or Help (the palette
opened over the sheet still runs the panel commands).

No dialog hosts a terminal (the quick terminal and the plugin terminal node are in panes), so
there is no terminal rule inside `modalKey`.

## The put-away Undo toast (`undoTakes`)

Narrows `put-away-undo.md` "Keys": the toast gets cmd+z and Escape only when nothing else has a
use for them. A window capture `input` listener (installed with the keymap) marks the toast's
showing as edited (`stores/putAwayUndo.ts` `noteFieldEdit`), after which cmd+z in a field,
terminal or the code editor is theirs until a newer toast. Dictation writes without `input`, so
cmd+z after dictating still undoes the put-away; accepted. `[aria-controls]` excludes tabs
(`role="tab"` names its panel), so Escape on a focused pane tab still closes the toast.

## F2

The window's F2 tested `[role="tree"]`, which the sidebar lost when its list became a listbox,
so F2 in the list renamed the open thread and hid the key from the list's own handler (which
renames the cursor row). Same for a focused space tab and an editable plugin row, both confirmed
by a failing test. F2 now leaves `[data-shell-list]`, `[data-testid="space-tab"]`,
`[aria-keyshortcuts~="F2"]` and `[data-keys-local]` alone, and runs after the command bindings,
so a user's `f2` binding wins where a bare key fires (the content pane). `chordFires` is
unchanged: making function keys fire window-wide would take F2 from those same elements.

## The palette

- cmd+k closing it now calls `closePalette(true)`, as Escape does: the keyboard goes back to what
  had it, not to the thread's composer.
- `close()` sets `palette.open` false at once, but Radix keeps the content mounted for the exit
  animation, so a second Enter or click picked again. The content drops keys and clicks
  (capture) while the store says closed and is `pointer-events-none` when `data-state=closed`;
  `pick` and `submit` check the store too (the pending-Enter path is no event). A pick that
  reopens the palette (`ui.palette.open`) reopens in a microtask, so the new opening is not
  blocked. jsdom reproduces the double run: two key-downs inside one `act`.

## The floating composer

- cmd+l is left alone under a dialog or the palette, in a key recorder, and when the keymap
  already ran a user's command on it (`defaultPrevented`). The focus it schedules checks for a
  dialog again.
- Its Escape capture yields to a text field, a docked ask, the prompt with a completion or
  history card open (an empty or searching card has no `aria-controls`, so the card element is
  looked for), and dictation; and while collapsed it no longer swallows Escape on the pill (the
  window's Escape leaves full screen there, as elsewhere in the pane). It stays a capture
  handler: ProseMirror marks every Escape handled (`shell-25b-audits.md`).
- The completion-card case is unit-tested with the card element added by hand: typing a
  completion into ProseMirror needs a real browser.
