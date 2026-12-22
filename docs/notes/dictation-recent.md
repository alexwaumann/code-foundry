# Dictation: the recent ones (2026-12-22)

A dictation that landed in the wrong place, or nowhere, can be had again. ⌥⇧V tapped in any app
pastes the newest once more; held, it opens a picker of the last 20.

## Where it is

* `gui/recent.go`: the list, and `composerDictations`, which hears what goes into the composers.
* `gui/chord.go` (pure): a chord as a system hot key, and the tap or hold of it.
  `gui/hotkey_darwin.go`: Carbon's hot key.
* `gui/pastelast.go`: the chord followed, and the two commands. `gui/windowpaste.go`: our own window
  gets ready for a paste.
* `gui/picker.go`, `gui/picker_darwin.go`, `dictation-picker.html`, `src/picker/`,
  `src/api/picker.ts`: the picker. `gui/panel*.go` is the panel it shares with the overlay.
* `gui/hold.go`: `takeChord`, `pasteAgain`, `keepMissed`, and `land`, which keeps what lands.

## The words

* **They are in the host's memory and in no other place**: gone at quit, and cleared when dictation is
  turned off. Not on disk, in a log, in the daemon, in a read or in an event. Logs have lengths.
* **The page gets them by `ExecJS` in that one window** (`window.cfPicker`). A Wails event goes to every
  window, and Wails logs what a bound method returns at debug level, so neither carries them.
  `PickerService` answers its own window alone, and is given ids. A hidden page is sent null.
* **What goes into a composer** the host did not have: the window runs that session. The host reads the
  session's own stream beside it with the daemon's token, as `dictation-session-private.md` allows.
  The other way, the window handing its phrases to the host, would have put them through every
  composer, and missed one that closed as the last phrase came.
* **Kept**: what was pasted, what was left on the clipboard, and a hold that ended because its keys
  could no longer be heard ("Not pasted"). **Not kept**: what the user discarded, anything for a
  password field (it is still left on the clipboard, as before), and a script's
  `dictation.start`, which nobody put anywhere.
* Phrases a composer already has when its hold is discarded stay there, and are not in the list.

## The chord

* **It is the keybinding of `dictation.paste-last`** (`keybindings.dictation.paste-last`), so it is on the
  Keybindings page, `none` turns it off, and a command of the user's on ⌥⇧V wins. Settings ›
  Dictation has the same row. The daemon sends it to the host in the dictation snapshot
  (`paste_last_chord`), as it does the hold key.
* **A Carbon hot key**: it needs no grant, the app in front never sees the chord, and press and
  release both come. An active event tap would hold up every key on the Mac for it.
* The window's keymap matches keys by their place on a US keyboard, and so does this.
* **Another app may have the chord for itself.** Then a warning is logged, and the commands still work.
* **During a dictation it does nothing.** Its own Option starts a hold, which it cancels; the session of
  that one may still show as open for a moment (`chordStopWait`).
* **No tone, dip or plate for it.** The start tone waits 120 ms (it was 40), the plate 100 ms; the dip of
  Other audio comes with the tone. A chord typed slower than that can still sound. The microphone
  does open for the moment, as for every press of the hold key: waiting would cut the first word.
* **The paste waits for the chord's keys to come up**, at most a second: with Option and Shift down an app
  may read Cmd+V as another chord.
* With nothing to paste, a tap opens the picker, which says so.

### Dictate anywhere off

The chord is registered only while Code Foundry is the active app, so in every other app it stays
what that app makes of it, and the commands do nothing if another app is in front. The setting says
that dictation is for this app alone; a hot key taken from all the others would break that.

## The commands

`dictation.paste-last` and `dictation.recent.open` are `ForWindow` (`internal-commands.md`): the palette and
a keybinding run them, and the CLI, a thread, a page and a plugin are refused with `unavailable`.
Asking for a confirmation instead would have let an agent put the words in front of the user again
and again. `TestDictationRecentCommands` holds it. No other command emits a `ShowView` with a name the
caller chooses, so nobody reaches `hostIntents` around them.

## Into our own window

A paste into our own window goes by `paste:` to its first responder, which needs no Accessibility
grant, where another app gets Cmd+V. Holds into our own text fields use it too now. The window is
asked first (`dictation:take-paste`): it waits for a closing dialog, such as the palette the command was
picked in, gives the thread's composer the keyboard if nothing that takes text has it, and says
whether something does. No answer in a second, or no, leaves the text on the clipboard.

## The picker

* A non-activating panel that is the key window: the app in front stays the active one, so its caret
  is where it was when the picker has gone.
* It is made at the first dictation, so it is loaded when it is wanted, and shown once it has drawn.
* Escape, a click outside (the panel loses the keyboard, or a global mouse monitor hears it), the chord
  once more, or a dictation that lands closes it.

## Hex

After `paste/gesture.rs`, `paste_last.rs`, `recent.rs`, `return_to_app.rs`, `browse.rs` and
`paste_picker/`. The gesture and its 200 ms are the same. On purpose not the same:

* 20, in memory. Hex has a history on disk, 300 of them in its picker, with captures, scopes and the
  raw text.
* A hot key instead of Hex's session tap, for the reason above.
* The panel takes the keyboard for real. Hex reads the keys off its tap and leaves the focus.
* Escape closes at once; Hex clears the search first. The chord once more closes; Hex moves down.
* ⌘C stays open and says "copied".
* Where it cannot paste, the text waits on the clipboard as a hold's does; Hex shows an error.

## Found on the way

* `hostIntentWatcher` handled one hard-coded name. `hostIntents` is a map of them.
* A hold ended by a lost tap or a revoked grant threw away what was said. It is kept now.
* Option tapped while the microphone button's session ran in a composer discarded that session, so ⌥⇧V
  did too. A hold now discards only the session it opened.

## For the menu bar

`recentDictations.all()` and `onChange` are the submenu's list and its signal; `pasteLastService.pasteLast()`,
`openPicker()` and `pasteInto(text, app)` are its actions. While a menu is open the app in front is
still the one to paste into: ask `frontmost()`.

## Verification

Table tests: `TestRecentDictations`, `TestHoldKeepsWhatLands`, `TestComposerDictations`, `TestPasteAgain`, and those
in `chord_test.go`, `pastelast_test.go` and `picker_test.go`. Vitest: `src/picker/`, `dictation.hold.test.ts`,
`DictationSettings.test.tsx`. One e2e, `dictation-picker.spec.ts`: the page draws, scrolls the selection
into view and has the keyboard.

In the real window (`make gui-drive`, scratch home, macOS 27.2, screen locked, simulated focus), with four
made-up dictations put in the list by a throwaway patch: Recent Dictations from the palette opens
the panel, which has the keyboard while the app is not active; ↓, Return, Escape; both paste last and
the picker's Return put the text at the caret of the composer and restored the clipboard; dictation
turned off closed the picker and emptied its page; the CLI is refused both commands; no log had a word of
them. `RegisterEventHotKey` takes ⌥⇧V on macOS 27.

**Not verified live**: the chord from real keys, tapped and held, and that the app in front never sees
it; a paste into another app from the picker, and that the app keeps its caret; a click outside;
that nothing sounds or flashes; a composer's session heard by the host from a real daemon (no
microphone and no model on the test Mac: fakes only).
