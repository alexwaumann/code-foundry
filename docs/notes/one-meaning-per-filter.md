# A filter and a flag mean one thing

`thread.list` had `archived: true` for "these too", `pinned: true` for "only these" and
`onlyArchived` beside them. Whoever guessed wrong got a list, just not the one they asked for. Now a
name says what it does, and a wrong guess is refused.

## The rules (contractlint)

* `filter`: in what gives a list, a yes/no is asked of its items. `pinned: true` has only the pinned
  ones, `false` only the others, left out both. `sidebar` was half of that and now has its `false`.
* What a list leaves out by itself takes `include` or `only` (`pageapi.Inclusion`): `archived` and
  `resident` of `thread.list`, `archived` of `thread.reports`, `children`, `subagents` and `owned`
  of `thread.search`. A yes/no has no third value to say "only" with, and `true` read as both.
* `all` stays a yes/no in every command that has it: nothing is left out.
* Several of something are a list: `labels`, not `label: "a,b"`. On a command line a flag that can be
  repeated takes commas too. That goes for lists that are no filters as well: `--projects`, `--ids`
  and `thread label --remove`. `thread search --projects a --projects b` was one project named
  "a\nb"; `splitList` now splits at both.
* `flag-negative`: a yes/no is named for its yes. `pr.auto-merge` has `on`, `pr.task` has `clone`,
  and `thread.look` has `requested`, the word `pr.review.request` has for the same thing.
* `empty-word`: `""` is the empty list, as in `settings set`. `project.files.include` took `none`,
  so a file of that name needed `**/none`.

## Not filters

* `checkout.skills`' `user` names a source beside `checkouts`: alone it gives only the user's.
* `pr.dashboard`'s `projects` and `data.list`'s `--paths` fill a field of the result and leave the
  list as it is. Their docs began with "Also" and now say that.
* `file.match`'s `filesOnly` leaves folders out, and its name says so.
* `thread.new --no-project` stays: `--project` names one, so it cannot also say none.
* `none` of `thread.reports --status` and of `thread.send --reply` is a value: no report, no reply.

* `thread label <add>` takes one bare word, with commas, and `--add` once. A bare word that can be
  repeated takes all of them, and `thread label s-1234 bug`, as the other thread verbs are called,
  would add the id as a label. `--attachments` is repeated only, since a path can have a comma.

## Gotchas

* The bell keeps an action's arguments as they were posted. A review's button from before has
  `no-clone: "true"`; `notification.Action.Present` reads it as `clone: "false"`, beside what it does
  for `repo-slug`. Nothing is rewritten.
* `thread.search` with `subagents: "only"` finds no thread names: a name is nobody's message.
* The guide's topic `thread` has a budget of 29000 bytes and was near it. The two values are in the
  flag's usage, so its text only says that the thing is left out otherwise.
