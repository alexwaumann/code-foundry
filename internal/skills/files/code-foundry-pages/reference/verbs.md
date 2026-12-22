# Verbs pages use

{{cf.provenance}}

For the code-foundry-pages skill: what pages call most to change something. Two calls, and a name
works in the one its row has: `cf.invoke` refuses a name that only `cf.run` has as an unknown
action, and takes none of the other's flags.

## Actions: cf.invoke

The app's declared actions, the same in an HTML page and in a plugin's: `cf.invoke(name,
{arg: value})`, its arguments in camelCase. The code-foundry-plugin skill has the rest: its
`manifest.md` lists every operation with its arguments, and what they mean is in `pages.md` (pull
requests), `navigation.md` (what opens something), `threads.md`, `files.md` and `git.md`. A
result's `data` is the action's own, often null.

| Action | Args |
|---|---|
| `cf.invoke("pr.merge")` (asks first) | `repo` owner/name, `number`, `method` merge, squash or rebase, `headSha` (needed) the commit whose checks the user sees: in a detail the `headSha` of its commit part, never of its summary; in a list that of the row; `deleteBranch` (open pull requests based on the branch move to the merged one's base first) |
| `cf.invoke("pr.auto-merge")` (asks first) | `repo`, `number`, `method`, `headSha` as for a merge; or `on` false alone |
| `cf.invoke("pr.review")` | `repo`, `number`, `verdict` approve, comment or request-changes, `body`, `headSha` as for a merge |
| `cf.invoke("pr.comment")` | `repo`, `number`, `body` |
| `cf.invoke("pr.ready")`, `cf.invoke("pr.draft")`, `cf.invoke("pr.reopen")`, `cf.invoke("pr.close")` (asks first), `cf.invoke("pr.refresh")` | `repo`, `number` |
| `cf.invoke("thread.archive")` (asks when busy) | `id`; any thread |
| `cf.invoke("thread.open")` | `id`, nothing else: takes the user there |
| `cf.invoke("thread.pin")`, `cf.invoke("thread.rename")` | `id`; `pinned` true or false; `name` |
| `cf.invoke("composer.stage")` | `text` goes in the composer for the user to send (never sent); `thread` an id, needed, also for this one (cf.thread.id); its data says staged false when the thread is not on screen |
| `cf.invoke("url.open")`, `cf.invoke("file.open")`, `cf.invoke("file.reveal")`, `cf.invoke("editor.open")` | `url`; `path` (`line`) |

To copy text call `cf.copyText(text)` in the click handler: it resolves to whether it did.

## Commands: cf.run

Every other verb the CLI runs works the same way (`memory.add`, `view.open.url`…), as
`cf.run(verb, {flag: value})`: flags by name without the dashes; a value is a text, a number,
a boolean, or a list of these for a flag that takes several;
`code-foundry help <verb>` has the rest. A result's `data` is what the verb prints with `--json`,
and `message` what it prints without.

| Verb | Args |
|---|---|
| `cf.run("thread.archive")` | `archived` false unarchives: only a thread this one created (or below); another archived thread is refused that, and messages, pins and snoozes too |
| `cf.run("thread.open")` | `id`; `focus` true takes the user there, as `cf.invoke("thread.open")` does by itself; without it the tab opens but the user stays put |
| `cf.run("thread.snooze")` | `id`, `until` 1h, 3h, tomorrow, next-week, mon…sun or a date; or `save` true (no wake); `cf.run("thread.unsnooze")` ends it |
| `cf.run("thread.send")` | `id`; `text` the message; `reply` wanted or none, required when `id` is another thread than the page's |
| `cf.run("thread.new")` | `prompt`, `name`, `project` id, `new-worktree` true, `created-by` "" for a thread of the user's own; the new thread is the result's thread |
| `cf.run("settings.get")` (read) | `keys` a list of setting keys (default: all) |
| `cf.run("settings.set")` (shows the user a dialog; user-only settings refused) | `key`; `value` as it reads in the settings: a number, a boolean, a text, or a list of texts (`[]` empties it) |
| `cf.run("thread.usage")` (read) | `id` a thread's, or `all` true; `agent` a subagent's id |
| `cf.run("project.add")` | no args opens the Add Project dialog; `path` adds a folder without it (shows the user a dialog) |
| `cf.run("view.open.page")` | `path` an absolute .html path (write it into the page: its location is not it) opens as a tab beside this thread only (no card), with this bridge; `title` names its tab |
| `cf.run("view.settings")` | `page` general, appearance, memory, plugins, skills…; an unknown one lists them |
| `cf.run("theme.reset")` | `slot` dark or light (default: the one in use) back to the default theme; the user's themes stay |
| `cf.run("file.export")` (asks to replace a file) | `path` a file name, or a path in this thread's checkout to a folder that exists (no name starting with a dot); `text`, or `base64` for bytes; at most 256 KiB of call (about 190 KiB as `base64`) |

**Skipping the question.** Where a table says "asks", the app's dialog asks on the click.
`cf.invoke("pr.merge", {…}, {yes: true})` says yes to it up front and merges at once. Only when the
page has its own clear step for exactly this (a button that says "Merge now", naming the PR) or
the user asked for no question; otherwise leave it out. It goes beside the args, never among
them, and still needs the click. It answers what the CLI's `--yes` does: deleting uncommitted
work is asked all the same, and so is installing or enabling a plugin.

A page cannot download: an Export button saves into this thread's checkout, and the result's
`path` in its data says where. Build the contents in the handler and show the path:

```js
exportButton.addEventListener("click", async () => {
  const csv = rows.map((r) => [r.id, r.name].join(",")).join("\n");
  const r = await cf.run("file.export", { path: "rows.csv", text: csv });
  status.textContent = r.ok ? "Saved to " + r.data.path : r.code === "declined" ? "Not saved" : r.error;
});
```
