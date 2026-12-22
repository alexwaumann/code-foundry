# One shape for what a thread waits for

* `pageapi.WaitTarget` is what a subscription, a snooze (`snoozeEvent`) and the choices of
  `thread.snooze-events` have as `target`. Before, `target` was the kind in a subscription and the id
  in a snooze, and the id was a text whose form depended on the kind.
* The kind of a pull request is `pr`, the word of the flags, of `when` and of the operations.
* Only the public records changed (`internal/publicrecord/wait_target.go`). The database, protobuf
  and the setting `threads.snooze_events` keep the texts they have: `owner/name#123`,
  `plugin/event`, `at:<time>` and `every:<duration>`. Nothing stored is rewritten.
* A timer has `at` or `every`, never both. `every` is written as Ember's timers write it (`1h30m`).
* `thread.snooze` still takes `until-pr` and `until-plugin` as text, since a flag is one. The GUI's
  Until event menu builds it from the parts (`src/api/snoozeEvents.ts`), as a page has to.
