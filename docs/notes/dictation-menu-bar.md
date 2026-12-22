# Dictation in the menu bar

The menu bar item's menu (`gui/menubar_dictation.go`), beside Open and Quit:

| dictation is | the menu |
|---|---|
| ready | Start dictation · Paste last dictation ⌥⇧V · Recent dictations › — Microphone: *name* › · Add to vocabulary… · Pause hold key |
| running | the same, with Stop dictation |
| ready, no Accessibility | "Allow the hold key…" (Settings) in place of Pause |
| without a model, or loading one | "Download the dictation model…" / "Downloading the dictation model…" (Settings) in place of Start; what was said before can still be pasted; no set-up rows |
| refused the microphone | "Allow the microphone…" (System Settings) |
| failing otherwise | "Dictation is not working…" (Settings) |
| off | only Open and Quit. The item itself shows only with dictation and dictate anywhere on |

## Built as it opens

* **The item is ours, not Wails's.** Wails rebuilds a tray menu by replacing it, which closes an open one, and it
  keeps every label in a map of its own for good. `menubar_item_darwin.m` is an `NSStatusItem` whose delegate fills
  the menu in `menuNeedsUpdate:` and empties it after it closes.
* So nothing has to tell the menu of a change, there is no timer, and it never changes under the pointer. What
  changes while it is open shows the next time. `recentDictations.onChange` is not needed here.
* A part of the menu is a `menuSection`, a function that gives its items from what the host already holds. It runs on
  the main thread and waits for nothing: `holdService` publishes its status as an atomic snapshot for this.

## Decisions

* **10 recent dictations**, cut at 48 characters; "Show all…" opens the picker, which has all 20. A longer submenu
  is worse to read than the picker, which also searches.
* **Start is a hands-free dictation**: what a double tap does, through the same machine (`altHold.start`). It ends
  with Stop, a tap of the hold key, Escape, or the usual silence. Stop also ends a composer's or a script's session.
* **Start always goes somewhere.** A hold in Code Foundry with no composer or field to take the text does nothing;
  a row that did nothing would look broken. The text then goes to the app in front when it ends, or the clipboard.
* **The pause lasts until it is taken back**, dictation is turned off, or the app quits. A length of time would need a
  choice, and a key that comes back by itself mid-game is what the pause is against. It is not a setting: a key
  dead since last week looks broken.
* **While paused there is no event tap**, so no key is heard at all, and a dictation started from the menu ends by Stop
  or silence, not by a tap or Escape. A hands-free dictation that runs as the pause begins lands first. ⌥⇧V still works:
  it is a hot key, not the tap.
* Settings shows "Hold key paused" with Resume in place of the permission
  (`DictationAccessibility.paused`, reported by the host).
* Pause and resume are the commands `dictation.hold.pause` and `.resume`, for the window alone, like the other
  commands only the host can carry out. Microphone runs `settings.set` / `settings.reset`; Add to vocabulary runs
  `dictation.vocabulary.add` after opening the window, again until its page is there (10 s).
* **Escape belongs to an open menu.** The tap hears it too, so one between the menu's opening and its closing is not
  taken for the dictation's.

## Private

* The titles of Recent dictations are made as the menu opens and dropped after it closes. They reach no log, daemon,
  page or event. A failed command is logged without its arguments.
* While the menu is open its titles are on the screen, and an app with the Accessibility permission can read them, as
  it can read any menu. Nothing can be done about that short of not showing them.

## For what comes next

A new group is a `menuSection` in a file of its own, listed in `main.go`. A row that runs a command uses
`hostCommands.run`, or `show` if the window has to be there.

## Verification

Table tests: `menubar_items_test.go`, `menubar_dictation_test.go`, `hold_menu_test.go`, `hostcommand_test.go`,
`TestPasteRecent`, `TestDictationHoldPause`; the Settings row in `DictationSettings.test.tsx`.

In the real window (`make gui-drive`, scratch home, macOS 27.2, screen locked, simulated focus) with a throwaway patch:
an engine that answers with made-up sentences, a silent stand-in for the microphone, and a faked grant, tap and app in
front. The rows were picked by calling their actions, not by clicks. Start and Stop put text in the composer through the
real daemon; paste last and a chosen recent one put theirs there and gave the clipboard back; with another app in front
and no grant the text took the clipboard path (faked); pause, resume from Settings, and the pause gone after a
restart; Add to vocabulary with the window hidden; the microphone back to the system default; Show all… made the picker's
window; the menu with no model, and with dictation off. No log had the words.

**Not verified live**: clicks in the real menu bar; Start with our own window in front and really focused (without
simulated focus the page took no dictation); keys of any kind, so the pause and Escape against the real tap; a paste
into another app or a password field; the choice of a real microphone; the pause from the palette; Open and Quit from
the new item.

A drive hazard: `gui-drive.sh press enter` with the caret in the composer sends to a real Claude, on the user's account,
and its transcript goes to the real `~/.claude`.
