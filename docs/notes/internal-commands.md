# What only the app sets is internal

Some commands and flags are the app's own half of an action: a draft's bookkeeping, the
composer's text with its tags, the digest of what a dialog showed. They were in help,
`commands`, the guide, `daemon.capabilities` and the page contract, and a script or a page could
send them. A match on their help text ("(the GUI sets it)") kept some of them out of the guide.

`Command.Internal` and `ArgSpec.Internal` replace that match (`internal/command/internal.go`):

| Mark | Who has it |
| --- | --- |
| `ForWindow` | the app's window runs the command or sets the flag |
| `ForQuestion` (a flag) | the answer to a question carries it back, and nobody makes one up |
| `ForSearch` | the hidden run of the agent search it belongs to |

`Registry.List` leaves out what is not the caller's, so help, completion, the guide, the skills,
`daemon.capabilities`, `cf.run`'s names and `contractlint` have none of it without knowing of the
mark. `Invoke` refuses it: `unavailable` for a command, `invalid` for a flag. `Declared()` has
everything, for the settings' keybindings, the mock's generated files and the tests that hold
every command to a rule. The two lists are written out in `internal_test.go`, so that marking
something is a decision.

## What decides who a caller is

The credential of the request, and nothing the request says (`capability.Caller`, read in
`internal/daemon/auth.go`):

* **The daemon's token** (`<home>/daemon.token`) is the app's window. The Wails host and the dev
  page have it. A call with it is the window's only with a view and without another origin: the
  window itself says which calls it makes for a page or a plugin (`Context.FromWindow`).
* **A thread's token**, `cfthr_<id>.<signature>`, says which thread asks. The daemon signs it with
  a key that is new with each start. Every thread's Claude has its own as `CODE_FOUNDRY_TOKEN`
  beside `CODE_FOUNDRY_ENDPOINT`; it had the daemon's own token before. An action run of a thread
  gets the token alone and sends it over the Unix socket.
* **A search's token** (`cfcap_`) is as it was.
* **The Unix socket without a token** is the user's CLI. Nothing on the socket is the window, so
  a view in the context makes no window of it. A token that is no thread's is ignored there: it
  may be of another home's daemon.

This is no sandbox. A process of the same user can read `daemon.token`, and a thread that drops
its token is the user's CLI. It ends what a caller could simply claim: to be another thread, or
the window.

A question's flags need more, because the window hands on what it was given. `Invoke` seals each
value of `ConfirmError.Bind` (the value, a dot, an HMAC over command, flag and value) and takes
only a sealed one back. A question that was open over a restart of the daemon is asked again.

## The sender of a message

`thread.send`, `thread.interrupt` and `thread.pass-up` had `--by`, which the CLI filled in from
`$CODE_FOUNDRY_THREAD` and anybody could set to another thread. It is gone.
`Context.SenderThread` is the thread whose token came with the call, or for a page in the window
the thread that shows it. `--context-thread` still chooses what the call is about; it no longer
says who asks. A thread's shell in the terminal is the user's and sends as the user, as before.

## Attachments

`--attachments` takes ordinary files and is repeatable (`thread.send`, `thread.new`,
`thread.new-like`): each is copied through `StageAttachment`, with its limits and its refusals. The
composer stages its files when they are dropped, and a file that is staged already is taken as it
is. The values are joined by newlines on the wire, like every repeatable path, so a comma is a
character of a name.

## What stays public

* `composer.new`: the only way to open a composer for a project from a script, and bindable.
* `tab.closes-with-thread`: a script that opens a log terminal for a thread has use for it.
* `dictation.start` and `dictation.stop`: a script can dictate. `--client` is gone, which only
  said who holds the microphone; the CLI is `cli`.
* `action.last`, `page.trust.set`, `thread.new --created-by`, the `--pane` of the open verbs, the
  find verbs: each does for a script what it does for the window.
* `--here`, `--from-thread` defaults and the like: the CLI fills them in, but they mean something
  when they are given.

`thread.placement.check` is removed: the window asks `ThreadService.CheckPlacement`, and a page or
a plugin has the read `thread.placement`.

## Gotchas

* A keybinding and a palette entry are the user's, not the caller's. `file.save` is internal and
  keeps cmd+s, its place in the palette and in the settings: these come from the window's own
  list and from `Declared()`.
* The GUI host runs `dictation.hold` for the hold key. It went over the Unix socket and now uses
  the loopback endpoint with the daemon's token, since the socket is never the window.
* The mock daemon has no tokens. There the window is a call with a view and the app's origin.
* `contractlint` refuses a public flag whose doc says that the app sets it (`command-internal`).
