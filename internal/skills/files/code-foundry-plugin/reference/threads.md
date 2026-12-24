# Show threads

{{cf.provenance}}

Every read here works in a page, in a Go backend and in a terminal. `reads.md` says how, and
what `select` and a failure's `code` are. All fields, with what each means, are in the types of
`@cf/view` and `pluginsdk/pageapi`, and `code-foundry data list thread.get --paths` lists them.

| Read | Arguments | Data |
| --- | --- | --- |
| "thread.list" | All optional, see below. | `items`, `more` when the limit left some out, and `total` without the limit. |
| "thread.get" | `{ id }`, any thread's. A linked view may leave it out for its own. | One thread, with the same fields. |
| "thread.pending" | `{ id? }` | What threads wait for the user to answer. |
| "thread.transcript" | `{ id, limit?, before?, after?, agent?, kinds? }` | The conversation, a page at a time. |
| "thread.item" | `{ id, item }` | One item of it, with nothing cut. Not to watch. |
| "thread.attachment" | `{ path, offset? }` | An image or a PDF of a message, in parts of 1 MiB: `size`, `next`, and the part as `mime` with `contents` (or `text`); read on from `next`. Not to watch. |
| "thread.agents" | `{ id }` | The subagents and what they do. |
| "thread.usage" | `{ id?, agent?, since? }` | Tokens and cost by model and day, without `id` of all threads there ever were. |
| "thread.subscriptions" | `{ id? }` | What wakes threads: other threads, pull requests, timers and so on. |
| "thread.commands", "thread.commands.builtin" | `{ id }`, `{}` | Slash commands. The second is not to watch. |
| "thread.mcp" | `{ id }` | MCP servers, their state and tools. |
| "thread.checkouts" | `{ id }` | Where it works, with the Git status of each place. |
| "thread.removed" | `{}` | Threads removed in the last 24 hours. |
| "thread.search" | `{ query, projects?, … }` | Finds names (`threads`) and what was said, by thread (`groups`). `children` and `subagents` take `"include"` or `"only"`, `plugin` a name. Not to watch. |
| "thread.prompts" | `{ id?, projects?, query?, limit? }` | What the user sent, newest first: `items`, and `more`. One thread's with `id`, the projects' with `projects`, else every thread's. Not to watch. |
| "thread.snooze.events", "thread.placement" | | What a thread can be snoozed until, where a new one would work. Not to watch. |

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
- `ids` is for threads you know. It also finds archived ones and those of plugins.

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
`every`. A subscription, a thread's `snoozeEvent` and "thread.snooze.events" all have it. The command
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
last 10 and the current one. With `{ artifact }` the list gives them as `versions` (`number`,
`createdAt`, `size`, `threadId`) and `current`. "artifact.edit" with `version` writes an earlier one
back to its files, keeping what they held; "artifact.open" with `version` shows one read-only.
"artifact.delete" deletes it once the user agrees, and leaves a file in a checkout.

## What waits for an answer

"thread.pending" has them in `items`, the oldest first. `kind` is `permission`, `question` or `plan`.
`summary` is the request in one line, and `input`, `questions` and `plan` are the whole of it.
One that a thread passed up for another has `passedUp`.

To answer, run the command `thread.respond` with the request's `threadId` as `id` and its
`requestId` as `request`, and `decision` (`allow`, `allow-session`, `deny`) or a question's `answer`:
nothing is assumed. From a click: `cf.run` in an HTML page, `Host.Invoke` in a backend.
Without one, open the thread for the user ("thread.open").

## A conversation

```js
const stop = cfView.watch("thread.transcript", { id, limit: 30 }, result => {
  if (result.ok) draw(result.data)
})
const older = await cfView.read("thread.transcript", { id, limit: 30, before: latest.before })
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
  "thread.item" has all of it, for when the user opens it.
- While Claude writes, the watch gives the whole page again up to 10 times a second. Key the rows
  by `id`, and watch few items: the ones above no longer change. For only the state of a
  conversation, such as the last message, use `limit: 1` and `kinds: ["assistant-text"]`.
- A subagent's items are left out. With its `id` of "thread.agents" as `agent` you get those.
  `agent` is that id everywhere: in "thread.usage" and in a request a subagent makes.
