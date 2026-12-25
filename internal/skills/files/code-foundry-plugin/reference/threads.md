# Show threads

{{cf.provenance}}

Every read here works in a page, in a Go backend and in a terminal. `reads.md` says how, and
what `select` and a failure's `code` are. All fields, with what each means, are in the types of
`@cf/view` and `pluginsdk/pageapi`, and `code-foundry command list thread.list` names them.

| Read | Arguments | Data |
| --- | --- | --- |
| "thread.list" | All optional, see below. | `items`, `more` when the limit left some out, `total` without the limit, and `pending`: what they wait for the user to answer. |
| "thread.read" | `{ thread, limit?, before?, after?, agent?, kinds?, full?, item? }`. A linked view may leave `thread` out for its own. | The conversation, a page at a time. With `item`, that one with nothing cut. |
| "thread.agents" | `{ thread }` | The subagents and what they do. |
| "usage.get" | `{ thread?, agent?, from?, to? }` | Tokens and cost by model and day, without `thread` of all threads there ever were. |
| "thread.subscriptions" | `{ thread? }` | What wakes threads: other threads, pull requests, timers and so on. |
| "mcp.list" | `{ thread }` | MCP servers, their state and tools. |
| "thread.commands.builtin", "thread.placement" | `{}`, `{ projects, branch? }` | Claude Code's own slash commands; where a new thread would work. Not to watch. |
| "thread.search" | `{ query, role?, projects?, … }` | Finds names (`threads`) and what was said, by thread (`groups`). `children` and `subagents` take `"include"` or `"only"`, `plugin` a name. With `role: "user"`, what the user sent instead, newest first, in `prompts` (`items` and `more`); `query` is then optional. Not to watch. |

A page can read any thread, not only its own. Nothing here has the value of a secret or of an
environment variable from the app's settings. What was said in a conversation is there as it was said.

## A list of threads

```tsx
const { data } = useResource("thread.list", { sidebar: true, snoozed: false, limit: 200 }, { select: [
  "items.id", "items.name", "items.status", "items.statusReason",
] })
```

- Without arguments: the 50 most recently active threads of the user that are not archived.
  `limit` changes the 50, and the command line's filters are there: `status`, `state`,
  `project`, `workspace`, `labels` (those that have all of them).
- What is left out by itself takes `"include"` or `"only"`: `archived` for the archived threads,
  `resident` for the app's own agents.
- `sidebar: true` leaves out the threads that other threads made, as the app does. `createdBy` takes a
  thread's id for those it made, and `descendantsOf` for all below it, as a tree, with `depths`:
  how far below it each of `items` is.
- `sidebar`, `snoozed` and `pinned` are for both answers: `true` has only those, `false` only the
  others.
- `thread` takes the ids of threads you know. It also finds archived ones, those of plugins and
  removed ones.
- `removed: "include"` (or `"only"`) adds the threads removed in the last 24 hours, with
  `removedAt` and what was kept of them.
- `report` takes a report's status, or `"any"`: only the threads that made such a report.

A watch of a list hears only of threads that are in it, come into it or leave it. Filter in the
arguments and not in the page. `busyTool`, `lastActivityAt`, `usageTotal`, `costUsd` and
`contextTokens` change all the time while a thread works, so select them only where you show them.

What a status means to the user, as the sidebar has it:

- **Working**: `busy`, or `idle` whose `statusReason` starts with `waiting`.
- **Needs the user**: `attention`, unless `statusReason` is `finished`. That is
  **done**, and the user has not looked yet.
- **Stopped in the middle**: `error`.
- Any other idle thread has nothing to do.

What a thread waits for is a `target` with its `kind`: `thread` has `threadId`, `action-run` has
`runId`, `pr` has `repo` and `number`, `plugin` has `plugin` and `event`, `timer` has `at` or
`every`. A subscription and a thread's `snoozeEvent` both have it. The command
`thread.snooze` takes one as text: `until-pr` as `owner/name#123`, `until-plugin` as `plugin/event`.

## Artifacts

What a thread made for the user to keep: a page (HTML), a document (Markdown) or images.
"artifact.list" has them, the latest change first: `{ thread }` or `{ project }` for theirs,
`{ artifact }` for one by its id. `kind`, `title`, `description` and `icon` say what it is, `files`
where it is, and `threads` who links it. An artifact belongs to no thread: it links itself to each
that attaches, edits or opens it.

"artifact.open" opens one in a tab, "artifact.edit" changes its title, description or icon, and
"thread.artifact.link" links it to a thread, or with `linked: false` takes it off.

`{ saved: true }` lists the user's library. "artifact.save" puts one there (`saved: false` takes it
out): it then outlives its threads, and keeps a version at the end of each turn that changed it, the
10 newest and the current one. Each artifact has them as `versions` (`number`, `createdAt`, `size`,
`threadId`), and `current`. "artifact.edit" with `version` writes an earlier one back to its files,
keeping what they held; "artifact.open" with `version` shows one read-only. "artifact.delete"
deletes it once the user agrees, and leaves a file in a checkout.

## What waits for an answer

"thread.list" has those of its threads in `pending`, the oldest first. `kind` is `permission`, `question` or `plan`.
`summary` is the request in one line, and `input`, `questions` and `plan` are the whole of it.
One that a thread passed up for another has `passedUp`.

To answer, call the action `thread.respond` with the request's `threadId` as `thread` and its
`requestId` as `request`, and `decision` (`allow`, `allow-session`, `deny`) or a question's `answer`:
nothing is assumed. Without a click, open the thread for the user ("thread.open").

## A conversation

```js
const stop = cfView.watch("thread.read", { thread, limit: 30 }, result => {
  if (result.ok) draw(result.data)
})
const older = await cfView.read("thread.read", { thread, limit: 30, before: latest.before })
```

- The last `limit` items come, oldest first. A page is read both ways: `before` is there when
  there are items before it, and `after` when there are items after it. Give either back under
  the same name for the next page, and put the older ones above. A page whose item is gone, since
  the conversation was started over, fails with `changed`: start again without it. `etag` is
  another one whenever the page is.
- Every `kind` has its text in `text` and the rest in one object: `message`, `tool`, `request`,
  `turn`, `compaction`, `note`, `artifact`, `visual` or `theme`. A later app may have kinds that you do not
  know. Skip them.
- Texts over 32 KiB, and a tool's input and output over 4 KiB, are cut. `truncated` is then set, and
  "thread.read" with its `item` has all of it, for when the user opens it.
- While Claude writes, the watch gives the whole page again up to 10 times a second. Key the rows
  by `id`, and watch few items: the ones above no longer change. For only the state of a
  conversation, such as the last message, use `limit: 1` and `kinds: ["assistant-text"]`.
- A subagent's items are left out. With its `id` of "thread.agents" as `agent` you get those.
  `agent` is that id everywhere: in "usage.get" and in a request a subagent makes.

## Change a thread

The app's own actions do it, by the names and arguments of its command line, in camelCase. Each
of one thread takes it as `thread`; a plugin's page in a thread's tab may leave it out for that one.

| Action | Does | Resolves with |
| --- | --- | --- |
| `thread.new`, `thread.fork` | Starts a thread, or one that goes on with this conversation. Its tab opens with `focus`. | `{ thread, reused }`: the thread, and whether one with the same `key` was there already; the fork. |
| `thread.send`, `thread.message.cancel` | Sends a message, also mid-turn; takes back one Claude has not read. | What was sent; the message. |
| `thread.respond`, `thread.pass-up` | Answers a pending request; passes a worker's up to the user. | What is still pending; the request. |
| `thread.interrupt`, `thread.restart`, `thread.compact` | Stops the turn; restarts Claude with the same conversation; sends /compact. | What stopped; the thread; the compaction. |
| `thread.edit` | Model, reasoning, permissions, labels, budget, workspace. | The thread. |
| `thread.move`, `thread.project.add`, `thread.project.remove`, `thread.space.move` | Another checkout or project; a project more or less; another space. | The thread; the space's revision. |
| `thread.snooze`, `thread.unread` | Snoozes (`thread` is a list) until a time or an event; marks idle ones unread. | The threads. |
| `thread.subscribe`, `thread.unsubscribe` | What wakes a thread, as "thread.subscriptions" has it. | The subscription; what was removed. |
| `thread.report`, `thread.ask`, `thread.visual.add`, `thread.shell.stop` | What a thread does for itself: a report, a question to its creator, a visual, a stopped shell. | The thread; the visual. |
| `thread.remove` | Forgets a thread, stopping Claude first. | The threads. |

```js
const t = await cfView.invoke("thread.new", { project, prompt: "Fix the flaky login test", focus: false })
if (t.ok) await cfView.invoke("thread.send", { thread: t.data.thread.id, text: "Run it ten times first." })
```

A page in a thread's tab acts as that thread would with the command line, and is asked what it
would be asked; a page of no thread as a new thread would. So `thread.new` and `thread.edit` ask
first in the app's dialog for a looser permission mode than that, and `thread.remove` does unless
the page's thread started the one it removes.
