# Ember, searches, preferences and dictation

{{cf.provenance}}

What the user tells Ember and the app's agents, and what came of it. How to read, watch and
select is in `reads.md`. The daemon has all of this whether or not the app shows it, so a watch
is right with no window open too. Nothing here changes anything.

"Watch" says whether it can be watched. `code-foundry data list <name> --paths` has every field.

## Ember

Ember is the user's resident agent, with a board of tasks and a thread to work on each.

| Name | Arguments | Watch | Data |
| --- | --- | --- | --- |
| "ember.status" | `{}` | yes | `enabled`, `threadId` of its chat, `contextTokens`, `consolidating`, `counts` of tasks by state. |
| "ember.board" | `{ from?, to?, limit? }` | yes | `items`: the open tasks and those closed today, or on the days `from` to `to` (YYYY-MM-DD), each with its `state`, `outcome` and the `thread` that works on it. `more`: closed ones are left out; `total` counts all. And `timers`. |
| "ember.task" | `{ id }` | yes | One task, with the same fields. |
| "ember.request.list" | `{ query?, from?, to?, limit? }` | yes | `items`: what the user asked for, with `taskIds`, newest first; `more`. |
| "ember.request.messages" | `{ query?, from?, to?, limit?, after? }` | yes | `items`: the messages of the user to Ember, newest first; `more`, and `next` to give as `after` for the older ones. |
| "ember.followup.list" | `{ state?, project?, title?, day?, from?, to?, zone?, … }` | yes | `followUps` that Ember does at a set time, in `zone`, and `proposals` that wait for the user. |
| "ember.memory.list" | `{}` | yes | `items`: what Ember remembers. |
| "ember.task.versions" | `{ id }` | yes | `items`: the results saved when the task was completed. |
| "ember.task.version" | `{ id, version }` | no | `items`: the files that differ in one, as "git.compare" lists them; `more` if more differed than were saved. |
| "ember.task.version.file" | `{ id, version, path }` | no | `base` and `head` of one file. |
| "ember.recall" | `{ query?, from?, to?, limit?, after? }` or `{ around }` | no | `items`: messages, replies, tasks and reports that have all words of the query; `more`, and `next` to give as `after`. |
| "ember.archive.list" | `{}` | yes | `items`: chats from before a reset. |
| "ember.archive.read" | `{ id, after? }` | no | 50 messages as `items`; `more`, and `next` to give as `after` unless they are the last. |
| "ember.reset.review" | `{}` | no | What a reset would clear, and its `blockers`. Only the user resets Ember, in Settings. |

- The board is kept when Ember is off. `enabled` of "ember.status" says which it is.
- A thread that works moves its task's `thread.lastActivityAt` all the time, so select what you
  show: `["tasks.id", "tasks.title", "tasks.state", "tasks.thread.status"]`.
- `unclosed` on an open task means that only Ember has to act: its thread has reported
  ("report"), or all its pieces are closed ("pieces").
- After a reset `resetId` of "ember.status" is another one: drop what you kept from before.
- In a terminal a thread's agent gets the status and the tasks alone, unless the thread is
  Ember's own. The archives and the review of a reset are for the user.

## The user's searches of their threads

| Name | Arguments | Watch | Data |
| --- | --- | --- | --- |
| "search.recent" | `{}` | yes | `items`: the last 50, newest first. |
| "search.get" | `{ id }` | yes | One: `query`, `status`, the agent's `steps`, `hits` and `answer`. |
| "search.activity" | `{}` | yes | `running`, `runningId`, and `unseenId` of a result that waits for the user. |

Watch "search.get" to follow an agent as it searches. It tells of every step, at most ten times
a second. `[2]` in `answer` stands for the hit with `n: 2`.

## Standing preferences

"memory.get" `{}`, also a watch: `entries` that every thread is given when it starts, each with
its `text` and `injected`, which is false for one that is left out (`leftOut` says why). Ember's
own memory is "ember.memory.list".

## Dictation

| Name | Arguments | Watch | Data |
| --- | --- | --- | --- |
| "dictation.status" | `{}` | yes | `enabled`, `state`, `error`, `micDenied`, `model` and its `download`, and the open `session`. |

`session` says that the user dictates, and since when. What they say is in no read, as it may go
to any other app. For words in a field of your own page, see
[dictating text](navigation.md#dictating-text).
