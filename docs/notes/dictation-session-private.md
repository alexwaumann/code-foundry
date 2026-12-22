# What the user dictates is in no public read

`dictation.session` is gone from the page operations, and with it from `data read`, `data watch`,
`cf.read`, `cf.watch` and `cfView`, which all go through `pluginsdk/pageapi`. It gave every page and
every thread's agent the words of each session as they were heard, also those that the hold key
pastes into other apps (`clientId: "system"`), and kept the last session's until the next one.

* The store keeps no transcript any more. A phrase leaves it once, on the bus, for the one
  `DictationService.Session` stream of the composer or the overlay that opened the session.
* The other ways to the words were checked. `EventService` (`events`) has no dictation source. No
  verb prints a phrase: `dictation.start` and `dictation.stop` print the status. The daemon's log has a
  phrase's length only, and the engine writes its text to stderr with `-v` alone, which the daemon
  never passes. The pages listener serves no RPC, CORS refuses its origin, and neither
  bridge passes on a Connect call, so a page cannot reach `DictationService`. A scoped token
  (agent search) is refused it too: `internal/capability` allows by name.
* The Wails host reads the stream of a composer's session beside the window, with the daemon's token,
  and keeps the last 20 dictations in its own memory for the user to paste again
  (`dictation-recent.md`). The daemon still keeps none, and no read, verb or event has them.
* What stays: a program that runs as the user and reads the daemon's token from the home can call
  `DictationService` as the app does. The token is the boundary there (ARCHITECTURE §4), and a
  process of the user can read more than that.
* `TestEveryReadIsPublic` has a reason for it, `spoken`, so the next field with words of the user is
  listed there and not published by default.

`dictation.status` lost what only the Settings dialog shows: the Mac's hardware, the microphones and
the pick among them, what macOS lets the hold key do, and `session.clientId`, which told whether the
user dictates into the app or into another one. `bytesPerSecond` is left out until it is known. The
text of `dictation.status` says the same as its `--json` (§15), so it lost the Mac and the hold key
too. `dictation.allow` still says why it is not needed, and Settings → Dictation shows both.
