# Keyboard focus: mount, launch, dialog close (fuzz group F)

A fuzz pass found three ways the keyboard ended up somewhere other than the focused pane. The
rule all three fixes follow: the keyboard follows the layout's focused pane; an explicit focus
request still wins; an open dialog or sheet never loses the keyboard to any of this.

## F1: a New thread composer in an unfocused pane took the keyboard

`components/compose/Composer.tsx` focused its prompt a frame after mount and on every
`focusComposer()` (`ui.composerFocusSeq`, window-wide), in whatever pane it was. A thread archived
alone in an unfocused pane, a space switch or a reload left a composer there that took the
keyboard (and, the last input being a key, the layout focus with it).

- `shell/paneContext.ts` `paneServesFocusNow(paneId)`: the getter twin of
  `useServesFocusRequests`, read from the layout store at the moment of the focus. Null (outside
  the shell: an empty space's composer, the gallery, tests) serves.
- Both composer focus paths (mount/request, and back after a failed send) check it inside the
  deferred frame. The pane's `focused` flag is deliberately not a dep: a click on a control in an
  unfocused composer focuses its pane, and a re-run would focus the prompt a frame later and
  close the popover the click opened. The effect depends on the pane's id, which does not change.
- A request made while the pane was not focused is not replayed when it gains focus: the effect
  only runs on a new request.

## F2: after a launch or reload the keyboard was on `<body>`

Nothing asked the focused pane for the keyboard when the shell first drew. `shell/legacyImport.ts`
`drawWhenSettled` (the one place the shell is latched to "shell") now calls `focusPaneAtStart()`
on that transition only, which asks the current space's focused pane (`requestPaneFocus`) unless
something has the keyboard, a dialog is open, a request is already waiting (a CLI focus intent), or
the space has no pane. Done at the latch, not in a view effect: it runs once by construction.

The panes are not mounted yet at the latch; `OpenPane` serves the request as it mounts. A dialog
can open between the two (the update dialog at launch), so `OpenPane` now skips `focusInto` when
`heldByModal(document.activeElement, body)` (the request still counts as served).

F1 must land with F2: without F1, a composer in another pane takes the keyboard back a frame later.

## F3: Help, Remove space and Merge dropped the keyboard on close

Radix's modal `Dialog.Content` cancels its focus scope's own return on close and focuses its
`Dialog.Trigger` (`@radix-ui/react-dialog` `DialogContentModal` `onCloseAutoFocus`). These three
open from a store or a key and have no trigger, so the keyboard fell to `<body>`.

`shell/keyboardReturn.ts`:

- `returnKeyboard(e, to, closing?)` for `onCloseAutoFocus`: back to `to`, else into the focused
  pane (`keyboardIntoFocusedPane`, moved here from `spaceActions.ts`). It leaves the keyboard alone
  when it already moved somewhere real, or when another modal is open and `to` is not in it (Help
  closed by opening Settings; Help opened over Settings goes back into Settings). `closing`
  defaults to the event's target, the dialog content.
- `useKeyboardReturn()`: `remember()` first thing in `onOpenAutoFocus` (Radix fires it before it
  moves the keyboard in), `onCloseAutoFocus` returns it. A second `remember` while it shows keeps
  the first.
- Merge: `SplitButton` passes the pressed button to `onRun` (WebKit does not focus a clicked
  button, so the active element is not the opener); `ShownMergeButton` keeps it in a ref. After
  Confirm the button is busy; if it cannot take focus the pane does.

Not changed: other store-opened dialogs (`ConfirmDialog`, `SnoozeDialog`, `UpdateDialog`,
`ActionRunDialog`) likely drop the keyboard the same way. A default in the shared
`components/ui/dialog.tsx` would change every dialog and was left out on purpose.

## Gotchas

- Radix dispatches the close-autofocus event in a `setTimeout(0)` after the content unmounts:
  component tests wait for it (`vi.waitFor`).
- Radix composes the handlers user-first and skips its own when the event is prevented, so
  `returnKeyboard` always prevents.
