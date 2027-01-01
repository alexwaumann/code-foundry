# Verbs pages use

{{cf.provenance}}

For the code-foundry-pages skill: what pages call most to change something. Two calls, and a name
works in one of them alone. An operation of the app (an action, or a read of `cf.read` and
`cf.watch`) goes through its own call, also when the CLI has a verb of that name; `cf.run` runs a
plugin's own commands and nothing else, and answers `invalid` for any other name, saying which call
it is.

## Actions: cf.invoke

The app's declared actions, the same in an HTML page and in a plugin's: `cf.invoke(name,
{arg: value})`, its arguments in camelCase. The code-foundry-plugin skill has the rest: its
`operations.md` lists every operation with its arguments, and what they mean is in `pages.md` (pull
requests), `navigation.md` (what opens something), `threads.md`, `files.md` and `git.md`. A
result's `data` is the action's own, often null.

| Action | Args |
|---|---|
| `cf.invoke("pr.merge")` (asks first) | `repo` owner/name, `number`, `method` merge, squash or rebase, `head` (needed) the commit whose checks the user sees: in "pr.get" the sha of its commit, never the head of its pullRequest; in a list the head sha of the row; `deleteBranch` (open pull requests based on the branch move to the merged one's base first) |
| `cf.invoke("pr.auto-merge")` (asks first) | `repo`, `number`, `method`, `head` as for a merge; or `on` false alone |
| `cf.invoke("pr.review")` | `repo`, `number`, `verdict` approve, comment or request-changes, `body`, `head` as for a merge |
| `cf.invoke("pr.comment")` | `repo`, `number`, `body` |
| `cf.invoke("pr.draft")`, `cf.invoke("pr.close")` (asks first) | `repo`, `number`; `draft` false marks it ready, `closed` false opens it again |
| `cf.invoke("thread.archive")` (asks when busy) | `thread`; any thread; `archived` false unarchives it |
| `cf.invoke("thread.open")`, `cf.invoke("terminal.open")` | `thread` of the thread, `terminal` of the terminal; takes the user there; with `focus` false its tab opens and they stay put; `item` a message of the thread, its id or #12 as thread.read gives them, scrolled to the top |
| `cf.invoke("terminal.new")` | `thread` an id, or `cwd` a folder in a checkout of a project, or `workspace` a workspace's id or name for its folder, or `noThread` true for the home folder; `run` a command line typed into the new shell; `focus` false as above |
| `cf.invoke("thread.pin")`, `cf.invoke("thread.rename")` | `thread`; `pinned` true or false; `name` |
| `cf.invoke("thread.send")` | `thread` an id, needed, also for this one (cf.thread.id); `text` the message; `reply` wanted or none, required when `thread` is another thread than the page's |
| `cf.invoke("thread.new")` | `prompt`, `name`, `project` id, `newWorktree` true, `createdBy` "" for a thread of the user's own; the new thread is the data's thread. The user goes there only if they clicked, and `focus` false keeps them put |
| `cf.invoke("thread.snooze")` | `thread` a list of ids; `at` 1h, 3h, tomorrow, next-week, mon…sun or a date; or `save` true (no wake); `snoozed` false ends it. The other actions on threads are in threads.md of the code-foundry-plugin skill |
| `cf.invoke("composer.stage")` | `text`, a `quote` (an object of file, lines and text) or `attachments` go in the composer for the user to send (never sent); `thread` an id, needed, also for this one (cf.thread.id); its data says shown false when no window shows the thread, which then gets it once one does |
| `cf.invoke("composer.open")` | a new thread's composer in a tab, or the space's empty one, with `text` and `attachments` as for composer.stage (never sent); `project` or `workspace` an id, `like` a thread's id, or `noProject` true; `worktree` a checkout's path from worktree.list, which names its project; `focus` false as above |
| `cf.invoke("space.new")`, `cf.invoke("space.rename")`, `cf.invoke("space.move")`, `cf.invoke("space.focus")`, `cf.invoke("space.remove")`, `cf.invoke("pane.focus")`, `cf.invoke("pane.move")`, `cf.invoke("pane.resize")`, `cf.invoke("pane.collapse")`, `cf.invoke("pane.close")`, `cf.invoke("tab.focus")`, `cf.invoke("tab.move")`, `cf.invoke("tab.rename")`, `cf.invoke("tab.close")`, `cf.invoke("tab.reopen")` | as the CLI's verbs of the same names: `space` an id or name, `pane`, `tab`, `direction`, `edge`, `index`, `size`; the data is the change, with the layout's revision; cf.read("layout.get") says where everything is. Those that only move the user (pane.focus, space.focus) need a click in the page; `focus` false as above. A page in a thread's tab names the space, pane or tab |
| `cf.invoke("thread.next")`, `cf.invoke("help.open")`, `cf.invoke("thread.goto")`, `cf.invoke("pr.goto")`, `cf.invoke("file.goto")` | `among` list, waiting or done for the next thread; `page` guide or shortcuts; `query` for the app's own switcher; only just after a click in the page; the data counts the windows that showed it, for thread.next it is the thread it went to. With `{ pick: true }` a switcher opens nothing, and the data is what the user picked: `{ thread }`, `{ pullRequest }` or `{ file }` |
| `cf.invoke("url.open")`, `cf.invoke("file.open")`, `cf.invoke("file.open-in")` | `url`; `path` (`line`; for an HTML file `look`, rendered or source, which changes its open tab where it is); `path` with `line` or `app`, an editor's bundle id from file.apps, or com.apple.finder for Finder |
| `cf.invoke("project.add")` | `path` adds a folder, `repo` owner/name clones it. With `{ ask: true }` as the third argument, the Add Project dialog opens instead (on the tab `from` names: folder, github or new; with `repo`, the GitHub tab with that repository looked up, and the clone is the user's click), only just after a click in the page, and the call waits for the user there: its data is the project added, or a workspace (a folder of repositories). Code declined: they closed it. Code unavailable: no window could show it, with the reason. Code running: a clone outlasted the call, and your watch of project.list gets the project. Code timeout: no answer in 10 minutes, and the dialog stays. One dialog at a time, and none over one the user has open already (too-many). The same option opens the dialogs of workspace.new, project.publish, action.add, action.edit, thread.snooze, thread.move and space.remove |
| `cf.invoke("workspace.new")`, `cf.invoke("action.add")`, `cf.invoke("action.edit")` | workspace.new without `projects` or `root`, and action.add without `name` or `command`, fail on what is left out. With `{ ask: true }` (the row above) the dialog asks the user for it, and the call answers with what they save |
| `cf.invoke("worktree.new")`, `cf.invoke("git.pull")` | `project` an id and `branch` for a new worktree, whose path is in the data; `worktree` the path for a pull. The other actions of projects, workspaces, worktrees and Git are in git.md of the code-foundry-plugin skill |
| `cf.invoke("file.write")` | `path`, absolute or with `base` a folder, in a folder that exists; `text`, or `contents` in base64 for bytes; a file that is there is replaced only with `etag` from "file.stat", and otherwise the code is "changed" and the error has the etag it has now; asks nothing; up to 1 MiB of text or bytes, however JSON escapes it |
| `cf.invoke("settings.set")` (asks for a few: the description says which; user-only settings refused) | `key` and `value` lists, one value per key, as one change: a value as the settings file reads it: a number, true or false, a list with commas between its items ("" empties it); one refused key changes nothing |
| `cf.invoke("settings.reset")` | `key`; appearance.theme_dark or appearance.theme_light goes back to the default theme, the user's themes stay |
| `cf.invoke("settings.open")`, `cf.invoke("usage.open")`, `cf.invoke("theme.open")`, `cf.invoke("mcp.open")` | Settings on `page` (general, appearance, memory, plugins, skills…) or at a `setting`; the Usage page; the theme editor on `theme` (a curated one is copied first); a thread's MCP servers in a tab, `thread` an id; only just after a click in the page, `focus` false as above for mcp.open |
| `cf.invoke("theme.set")`, `cf.invoke("theme.save")`, `cf.invoke("theme.restore")`, `cf.invoke("theme.delete")` (asks first) | `theme` an id from "theme.list"; `data` the theme file's JSON to save, `apply` true to wear it; `version` from the theme's history to restore |
| `cf.invoke("memory.add")`, `cf.invoke("memory.remove")` (asks first) | `text`; `entry` as "memory.list" numbers them, or `all` true |
| `cf.invoke("notification.post")`, `cf.invoke("notification.withdraw")`, `cf.invoke("notification.dismiss")`, `cf.invoke("notification.snooze")` | the bell: `title`, `body`, `key` to update or withdraw it later; `notification` a list of ids from "notification.list", or `all` true; `until` 1h, tomorrow or a date |
| `cf.invoke("search.start")`, `cf.invoke("search.stop")`, `cf.invoke("search.promote")`, `cf.invoke("search.remove")` | `question` for an agent search; `search` an id from "search.list"; promote makes the search a thread, its id in the data |
| `cf.invoke("skill.install")`, `cf.invoke("skill.enable")`, `cf.invoke("skill.update")`, `cf.invoke("skill.uninstall")` (asks first) | `skill` a name from "skill.search" or "skill.list"; `enabled` false disables it |
| `cf.invoke("dictation.model.download")`, `cf.invoke("dictation.model.remove")` (asks first), `cf.invoke("dictation.vocabulary.add")`, `cf.invoke("dictation.vocabulary.remove")` | the model in the background, its progress in "dictation.status"; `term`, with `misheard` the forms it is heard as |
| `cf.invoke("dialog.show")` | a question of the page's own in the app's dialog ("Discard the draft?"), only just after a click in a page the user trusts: `title`, `text` in Markdown, `buttons` one to three, each an id, a label and destructive true or not (the app adds Cancel, and the last is the main one); `subtitle`, `notice` of a tone and its text, `cancelLabel`, `position` center. The data is `{status: "resolved", data: {button}}`, or `{status: "cancelled", reason}` when the user closed it: a no, so ask again only after their next click. One at a time (too-many); no window is unavailable |
| `cf.invoke("page.open")` | `path` an absolute .html path (write it into the page: its location is not it) opens as a tab beside this thread only (no card), with this bridge; `title` names its tab; `browser` true opens it in the user's browser instead; `focus` false as above |
| `cf.invoke("artifact.attach")`, `cf.invoke("page.export")` | `path` a list of files under home, `thread` an id: a card for them in that thread; `path` a page and `to` an .html path: the page as one file that needs no app (asks before it replaces a file) |
| `cf.invoke("terminal.quick")`, `cf.invoke("terminal.send")` (asks first), `cf.invoke("terminal.remove")` | `thread`, `open` false closes it, `run` a command line for it; `terminal` an id from "terminal.list", `run` a command line, or `text` or `keys` typed into it; `terminal` ends and goes. A plugin's page may open a quick terminal, never with `run`, and is refused terminal.send |

To copy text call `cf.copyText(text)` in the click handler: it resolves to whether it did.

## A plugin's commands: cf.run

An installed plugin's own command, `plugin.<name>.<command>` as `code-foundry command.list` lists
it, runs as `cf.run(command, {arg: value})`, from a click like an action: a value is a text, a
number, a boolean, or a list of these. A result's `data` is the command's JSON, and `message` its
text. No plugin command only reads, so each one needs the click.

## A thread's turn

To start a turn and show how it went, follow the thread: a page holds no call open while a turn
runs. thread.new and thread.send resolve once the watch shows their turn, busy or already over, so
note the thread's `statusChangedAt` before the call: the turn is over at the first value after the
call resolved whose `status` is not busy and whose `statusChangedAt` is another. That value says how
it went:

- `needsAnswer` true: it waits for the user, `needs` says for what (permission, question or request).
- `status` "error": it failed. `statusReason` says how (interrupted, crashed…), `error` what went wrong.
- Otherwise the turn ended: `statusReason` is "finished", and `status` attention until the user has
  seen it, idle after. `needs` "failed" is a turn that ended in an error of Claude's API, "budget" one
  stopped at the thread's budget. thread.read has what Claude said.

A message to a thread that is busy already may wait in line behind the turn that runs, and the
recipe then shows the end of that turn, before Claude has read the message: to follow the message's
own turn, send only while the thread is not busy, as the example does.

```js
let thread = null; // the thread as the watch last showed it
let before = null; // its statusChangedAt before the send, once the send has resolved
const over = () => before !== null && thread && thread.status !== "busy" && (thread.statusChangedAt ?? "") !== before;
cf.watch("thread.list", { thread: [id] }, (r) => {
  thread = r.ok ? r.data.items[0] : null;
  if (over()) { before = null; show(thread); }
});
sendButton.addEventListener("click", async () => {
  if (thread?.status === "busy") return (status.textContent = "The thread is still working");
  const was = thread?.statusChangedAt ?? "";
  const r = await cf.invoke("thread.send", { thread: id, text: input.value });
  if (!r.ok) return (status.textContent = r.error);
  before = was;
  if (over()) { before = null; show(thread); } // it may be over already
});
```

For a new thread there is no value before: watch it by the id in thread.new's result once that
resolves, and the turn is over at its first value that is not busy.

**Skipping the question.** Where a table says "asks", the app's dialog asks on the click.
`cf.invoke("pr.merge", {…}, {yes: true})` says yes to it up front and merges at once. Only when the
page has its own clear step for exactly this (a button that says "Merge now", naming the PR) or
the user asked for no question; otherwise leave it out. It goes beside the args, never among
them, and still needs the click. It answers what the CLI's `--yes` does: deleting uncommitted
work is asked all the same unless the call gives `force`, which says so, and installing or
enabling a plugin is asked all the same.

A page cannot download: an Export button writes into this thread's checkout, which "thread.list"
names, and the result's `path` in its data says where. Build the contents in the handler and show
the path. A second export to the same name is `changed`: its error has the etag to pass to replace
it.

```js
exportButton.addEventListener("click", async () => {
  const csv = rows.map((r) => [r.id, r.name].join(",")).join("\n");
  const t = await cf.read("thread.list", { thread: [cf.thread.id] });
  if (!t.ok) return (status.textContent = t.error);
  const r = await cf.invoke("file.write", { path: "rows.csv", base: t.data.items[0].worktreePath, text: csv });
  status.textContent = r.ok ? "Saved to " + r.data.path : r.error;
});
```
