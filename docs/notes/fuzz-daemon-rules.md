# Fuzz pass: daemon rules (group Q)

Four small rules a fuzz pass found broken.

## Q1 While Ember is off, nothing starts Ember's Claude

- A fourth resident hook, `SetResidentGate(name, fn)` (`internal/store/thread/residenthooks.go`),
  beside the create defaults, tools and wake note. Ember's store sets it in `New` and removes it
  in `Close`. The gate reads `Config().Enabled` itself, not the store's `enabled` field: the
  setting holds from the moment it changes (the store applies settings on its own goroutine)
  and on a daemon start with Ember already off (`disable()` never runs then).
- It is checked in two places, both before anything is written:
  - `send`, first thing after the thread lookup: the user's message, another thread's, and every
    wake (wakes go through `Send`).
  - the top of `startStopped`: also reached without a prompt by `running` (MCP refresh and
    reconnect) and by a move.
- The refusal is `ErrFailedPrecondition: Ember is off (code-foundry ember enable turns it on)`,
  the words `ember epoch` already uses. `thread send --wait` exits 1 with it; the GUI toasts it.
- The hook must not call back into the thread store but for `Snapshot` (same contract as the
  wake note). The fake (`threadtest`) runs it outside its lock for the same reason.
- Wakes while off are dropped, not queued: drain logs "wake not delivered" and the subscription
  counts as fired, the path an archived subscriber already takes. Turning Ember on again does
  not wake it. Nothing is lost for good: a task whose worker reported while Ember was off stays
  open on the board as "waiting for Ember to check" (`unclosed.go`), and the next wake to Ember
  lists it in its note. A wake that was not about a board task (a thread Ember watched by hand)
  is gone; that is the price of not starting a process the user turned off.
- GUI, in Ember's own file only (the thread parity decision: no shared thread file is edited for
  Ember): `EmberBody` reads `useEmberEnabled()`. While off the header says "Off" (no dot, no
  Board toggle, as before), the empty chat's prompt is not drawn, and a card "Ember is off." with
  "Open Ember settings" takes the composer's place. The row above it (Jump to bottom) stays, so
  the conversation is still easy to read. `EmberView.tsx` was dead (nothing imported it) and is
  gone.
- Not changed: the Board tab while off.

## Q2 A disabled plugin's open panel says it is turned off

- Disabling a plugin unregisters its commands, show command included, so `showState` said
  "unavailable" and the panel blamed the selection. `PluginSurface` now reads the plugin's own
  `enabled` first: "<Plugin> is turned off", the disabled reason when there is one (attention
  tone; today only "its permissions changed…"), else "Turn it on to use <surface>.", and an
  Enable button running `runPluginAction(plugin, "enable")` (consent dialog, failure handling,
  busy state). No stream, no Loading…, no opening bars while off.
- Gotcha, seen by driving it: after Enable the plugin store says enabled (state "disabled", then
  "starting", then "running") before the commands re-list, so "Not available here" flashed for a
  moment. Watching only for "starting" did not cover it. The rule: an enabled plugin that has not
  failed and whose show command is not listed at all is still coming up, so the panel shows the
  opening bars. A failed plugin loses its commands for good and still says "Not available here".
- Not taken: keeping the show command registered while disabled (it would come back in the +
  menu and the palette).

## Q3 Withdraw before posting

- `githubNotifier.reconcile` posted the plan's cards before withdrawing the stale ones, so at the
  source's cap (100) new cards were refused although the same plan freed their slots. It now
  withdraws first; a nil snapshot skips only the withdrawals. `reconcilePluginHealth` retires
  first for the same reason.
- Safe because the two sets never share a key (`ghPlan.Withdraw` is false for a posted key;
  `healthPlan` retires only cleared or absent plugins), so no card is withdrawn and posted again
  (which would lose its dismissed state).

## Q4 A linked MCP tab reads its own thread

- `McpSurface`'s thread is the panel key's (`thread:<id>`) when the tab is linked, else the
  selection's, the shape `PluginSurface`'s `useTabSelection` has. Every call below already took
  the thread id.
