# Ember, searches, preferences and dictation

{{cf.provenance}}

What the user tells Ember and the app's agents, and what came of it. How to read, watch and
select is in `reads.md`. The daemon has all of this whether or not the app shows it, so a watch
is right with no window open too. Nothing here changes anything.

"Watch" says whether it can be watched. `code-foundry command list <name>` names every field.

## Ember

Ember is the user's resident agent, with a board of tasks and a thread to work on each.

| Name | Arguments | Watch | Data |
| --- | --- | --- | --- |
| "ember.status" | `{}` | yes | `enabled`, `threadId` of its chat, `contextTokens`, `consolidating`, `counts` of tasks by state. |
| "ember.task.list" | `{ task?, state?, all?, from?, to?, after?, limit? }` | yes | `items`: the open tasks and those closed today, on the days `from` to `to` (YYYY-MM-DD) or, with `all`, on any day, each with its `state`, `outcome` and the `thread` that works on it. `task` (a list of ids) or `state` choose some. `more` and `next`: closed ones are left out; `total` counts all. And `timers`. |
| "ember.request.list" | `{ query?, from?, to?, limit? }` | yes | `items`: what the user asked for, with `taskIds`, newest first; `more`. |
| "ember.request.messages" | `{ query?, from?, to?, limit?, after? }` | yes | `items`: the messages of the user to Ember, newest first; `more`, and `next` to give as `after` for the older ones. |
| "ember.followup.list" | `{ state?, project?, title?, day?, from?, to?, zone?, … }` | yes | `followUps` that Ember does at a set time, in `zone`, and `proposals` that wait for the user. |
| "ember.memory.list" | `{}` | yes | `items`: what Ember remembers. |
| "ember.task.versions" | `{ id }` | yes | `items`: the results saved when the task was completed. |
| "ember.task.version" | `{ id, version }` | no | `items`: the files that differ in one, as "diff.get" lists them; `more` if more differed than were saved. |
| "ember.task.version.file" | `{ id, version, path }` | no | `base` and `head` of one file. |
| "ember.recall" | `{ query?, from?, to?, limit?, after? }` or `{ around }` | no | `items`: messages, replies, tasks and reports that have all words of the query; `more`, and `next` to give as `after`. |
| "ember.archive.list" | `{}` | yes | `items`: chats from before a reset. |
| "ember.archive.read" | `{ id, after? }` | no | 50 messages as `items`; `more`, and `next` to give as `after`. |

- The board is kept when Ember is off. `enabled` of "ember.status" says which it is.
- A thread that works moves its task's `thread.lastActivityAt` all the time, so select what you
  show: `["items.id", "items.title", "items.state", "items.thread.status"]`.
- `unclosed` on an open task means that only Ember has to act: its thread has reported
  ("report"), or all its pieces are closed ("pieces").
- After a reset `resetId` of "ember.status" is another one: drop what you kept from before.
- A page, a plugin and another thread's agent get the status and the tasks alone: the rest is
  what the user and Ember say to each other, and so is Ember's chat in "thread.read" and
  "thread.search", its prompts too. The archives are for the user.

## The user's searches of their threads

| Name | Arguments | Watch | Data |
| --- | --- | --- | --- |
| "search.list" | `{ search?, after?, limit? }` | yes | `items`: the last 50, newest first, or the one that `search` names: `query`, `state`, the agent's `steps`, `hits` and `answer`. `more`, and `next` to give as `after`. |

Watch "search.list" with `search` to follow an agent as it searches. It tells of every step, at
most ten times a second. `[2]` in `answer` stands for the hit with `n: 2`. For a mark such as the
sidebar's, watch it with `select: ["items.id", "items.state", "items.unseen"]`: a result that the
user has not looked at is `unseen`.

## Standing preferences

"memory.list" `{}`, also a watch: `items` that every thread is given when it starts, each with
its `text` and `injected`, which is false for one that is left out (`leftOut` says why). Ember's
own memory is "ember.memory.list".

## Dictation

| Name | Arguments | Watch | Data |
| --- | --- | --- | --- |
| "dictation.status" | `{}` | yes | `enabled`, `state`, `error`, `micDenied`, `model` and its `download`, and the open `session`. |

`session` says that the user dictates, and since when. What they say is in no read, as it may go
to any other app. A field of your own page takes what the user dictates with the hold key
as a paste, as any app's field does: there is nothing to call for it.
