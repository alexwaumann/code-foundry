# Verbs pages use

{{cf.provenance}}

For the code-foundry-pages skill: what pages call most to change something.

## Actions: cf.invoke

The app's declared actions, the same in every kind of page: `cf.invoke(name, {arg: value})`, its
arguments in camelCase (all of them: the code-foundry-plugin skill's `pages.md`). A result's
`data` is the action's own, often null.

| Action | Args |
|---|---|
| `pr.merge` (asks first) | `repo` owner/name, `number`, `method` merge, squash or rebase, `headSha` (needed) the commit whose checks the user sees: in a detail the `headSha` of its commit part, never of its summary; in a list that of the row; `deleteBranch` (open pull requests based on the branch move to the merged one's base first) |
| `pr.auto-merge` (asks first) | `repo`, `number`, `method`, `headSha` as for a merge; or `off` true |
| `pr.review` | `repo`, `number`, `verdict` approve, comment or request-changes, `body`, `headSha` as for a merge |
| `pr.comment` | `repo`, `number`, `body` |
| `pr.ready`, `pr.draft`, `pr.reopen`, `pr.close` (asks first), `pr.refresh` | `repo`, `number` |
| `thread.archive` (asks when busy) | `id`; any thread |
| `thread.pin`, `thread.rename` | `id`; `pinned` true or false; `name` |
| `composer.stage` | `text` goes in the composer for the user to send (never sent); `thread` an id (default: this one); its data says staged false when the thread is not on screen |
| `url.open`, `file.open`, `file.reveal`, `editor.open` | `url`; `path` (`line`) |

## Commands: cf.run

Every other verb the CLI runs works the same way (`memory.add`, `view.open.url`…), as
`cf.run(verb, {flag: value})`: flags by name without the dashes, values in plain text;
`code-foundry help <verb>` has the rest. A result's `data` is what the verb prints with `--json`,
and `message` what it prints without.

| Verb | Args |
|---|---|
| `thread.archive` | `archived` false unarchives: only a thread this one created (or below); another archived thread is refused that, and messages, pins and snoozes too |
| `thread.open` | `id`; `focus` true takes the user there: a click on a row is the user asking, so pass it from the click (without it the tab opens but the user stays put) |
| `thread.snooze` | `id`, `until` 1h, 3h, tomorrow, next-week, mon…sun or a date; or `save` true (no wake); or `clear` true |
| `thread.send` | `id`; `text` the message; `reply` wanted or none, required when `id` is another thread than the page's |
| `thread.new` | `prompt`, `name`, `project` id, `new-worktree` true, `created-by` "" for a thread of the user's own |
| `settings.get` (read) | `keys` a list of setting keys (default: all) |
| `settings.set` (shows the user a dialog; user-only settings refused) | `key`; `value` as a string |
| `usage.show` (read) | `thread` an id, or `all` true |
| `project.add` | no args opens the Add Project dialog; `path` adds a folder without it (shows the user a dialog) |
| `view.open.page` | `path` an absolute .html path (write it into the page: its location is not it) opens as a tab beside this thread only (no card), with this bridge; `title` names its tab |
| `view.settings` | `page` general, appearance, memory, plugins, skills…; an unknown one lists them |
| `theme.reset` | `slot` dark or light (default: the one in use) back to the default theme; the user's themes stay |
| `file.export` (asks to replace a file) | `path` a file name, or a path in this thread's checkout to a folder that exists (no name starting with a dot); `text`, or `base64` for bytes; at most 256 KiB of call (about 190 KiB as `base64`) |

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
