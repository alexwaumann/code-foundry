# thread unsubscribe takes several ids

An agent's sessions showed `code-foundry thread unsubscribe sub-1 sub-2` failing: the verb
took one subscription id, and an agent with several to remove passes them together.

## What changed

- `thread.unsubscribe`'s `subscription` arg is a positional, repeatable id list
  (`IDList` + `Repeatable`). `thread unsubscribe a,b`, `thread unsubscribe a b`, and a mix
  (`a,b c`) all reach Run as the same comma-joined list of full ids.
- One id (after duplicates are dropped) is today's single `Unsubscribe` call, with the same
  message and the same `--json` (`UnsubscribeThreadResponse`).
- Several ids: Run lists every subscription once and refuses (NotFound, "removed none")
  unless every id is listed; then it removes each, past one that fails, and reports the
  failures beside the removals with exit code 1, as the bulk thread verbs do
  (`eachThread`). Its `--json` is `{"removed": [...], "failed": [{id, error}]}`; the
  removed entries are the protojson subscriptions the single form shows.
- Several ids with a target (`--thread`, `--run`, `--pr`, `--plugin`, `--timers`) are
  refused, as one id with a target already was. No proto change.

## Decisions

- **The general positional machinery takes it.** `assignPositionals` already gives a
  repeatable positional every word left (view.panel.diff's paths), and the CLI joins a
  repeatable flag's values by newlines. The only rule in the way was `ArgSpec.validate`,
  which allowed a repeatable positional for paths only. It now allows one for an id list
  too, and `resolveIDList` splits entries on newlines as well as commas. A free-text
  positional string stays refused: joining its words by newlines would change its value.
- **A full id is checked, not only a suffix.** `resolveIDList` resolves suffixes and lets a
  value with the kind's prefix through for the daemon to judge. For one id that is fine
  (the daemon answers NotFound and nothing happened), but with several a mistyped full id
  would fail only after the others were gone. So the several-ids path lists first. A one-shot
  that fires between the listing and its removal is the "removal fails after resolution"
  case: reported, exit 1, the others still removed.
- One id keeps the old answer shape rather than the several-ids shape, so scripts reading
  `.removed` keep working either way; `failed` appears only with several.

## Gotchas

- The several-ids path makes one extra `ListSubscriptions` call (besides the one suffix
  resolution may make). It is in-process and cheap; not worth threading the resolver's
  listing through.
- The mock daemon's copy of the command (gui/frontend/mock/world.ts) still takes one id: the
  GUI only ever removes one (the Board's and the waiting strip's ×).
