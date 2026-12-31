# Read and change the app itself: settings, plugins, themes, updates

{{cf.provenance}}

How to call a read and a watch, select fields and tell failures apart: `reads.md`. Every field:
`code-foundry command list <read>`, and its meaning in the types. What threads used and cost is
`usage.get`, in `threads.md`.

| Read | Arguments | Gives |
| --- | --- | --- |
| `settings.get` | `{ keys? }` | The values of those settings, or of all, with what each is (title, type, options, default), where the file is, what in it is wrong and what waits for a restart. |
| `backdrop.list`, `backdrop.read` | `{}`, `{ name, offset? }` | The user's background pictures, and one, 1 MiB at a time. |
| `theme.list` | `{ theme? }` | The color themes with their colors, or that one. `selected`: the user's choice for its scheme. `contrast`: which colors of one of the user's themes are hard to read. |
| `plugin.list` | `{ plugin? }` | The installed plugins, or one: version, state, commands, surfaces, wakes, and what each adds to new threads (`environment`). |
| `plugin.logs` | `{ plugin, limit?, before?, after? }` | The end of a plugin's log. |
| `plugin.search` | `{ query?, fresh? }` | What the registries offer, those with every word of the query. |
| `notification.list` | `{ notification?, closed?, after? }` | The bell, or that one notification. With `closed`, also a page of that many closed ones, the latest first: `closed` is `{ items, more, total, next? }`, and `next` given back as `after` reads the page that follows. |
| `dictation.status`, `dictation.vocabulary.list` | `{}` | Whether dictation can be used and the user dictates now. The words it knows. |
| `skill.list`, `skill.search` | `{ skill?, worktree?, user? }`, `{ query?, kind?, tier?, fresh?, limit?, after? }` | Claude Code's skills, or those in the `.claude` folders of checkouts. Its marketplaces (`marketplaces`) and what they offer. |
| `app.status` | `{}` | Which version runs, whether there is a newer one and how far its download is, the daemon's process, whether the user has the window in front. |
| `command.list` | `{ command?, kind?, menu?, thread?, repo?, number? }` | What a page may call, by name; with `command`, one in full. With `menu`, what **Plugins ▸** offers (`views.md`). |

All can be watched but `backdrop.read`.

The list and the read of one plugin have the same record, so a row can be a component that watches its own:

```tsx
function PluginRow({ plugin }) {
  const { data } = useResource("plugin.list", { plugin }, { select: ["items.displayName", "items.state", "items.updateVersion"] })
  const p = data?.items[0]
  return <li>{p?.displayName} {p?.state === "running" ? "runs" : "is off"}</li>
}
```

- **Name the settings you need.** A watch of `{ keys: ["appearance.theme"] }` hears of no other.
  A value is JSON of the setting's `type`: `true` for a `bool`, `14` for an `int`, an array of
  texts for a `list`, else a text. `keybindings.<command>` is there while the command is, so a
  plugin that stops can make it `not-found`.
- **No read gives a secret.** A setting that holds one has `hidden` and `set` and no value.
  A plugin's `environment` has the names of variables. What plugins keep in the Keychain is nowhere.
  A log is what the plugin wrote, so never log a token.
- **A log** has its newest `limit` lines as `items`, oldest first. `before` is there while there
  are older ones: pass it back as `before` for those, and `after` likewise for newer ones. A watch
  gives the newest again at most ten times a second. `seq` starts at 1 again with the daemon.
- **What moves often:** `app.status` during a download, at most ten times a second.
- `skill.search` gives what the app read last, which it does about once an hour. `plugin.search`
  reads a registry again if the last time was more than an hour ago. Read either once with
  `fresh` to have them read again now.

## Change it

| Action | Arguments | Does |
| --- | --- | --- |
| `settings.set`, `settings.reset` | `{ key, value }` lists, one value per key; `{ key }` | Sets several settings as one change, or one back to its default. |
| `theme.set`, `theme.save`, `theme.restore`, `theme.delete` | `{ theme }`, `{ data, apply?, replace? }`, `{ theme, version }`, `{ theme }` | Wears a theme, saves one from its JSON, puts back an earlier version, deletes one of the user's. |
| `memory.add`, `memory.remove` | `{ text }`, `{ entry }` or `{ all }` | What new threads are told of the user. |
| `notification.post`, `notification.withdraw`, `notification.dismiss`, `notification.snooze` | `{ title, body?, key? }`, `{ key }`, `{ notification }` or `{ all }`, `{ notification, until }` | The bell. A `key` makes a second post update the first. With `toast: true` only a moment's toast; its `action` (such as `"Undo"`) is one button of the page's own, and the call answers once it was pressed or the toast went: `action` is `"pressed"` or `"closed"`. |
| `search.start`, `search.stop`, `search.promote`, `search.remove` | `{ question }`, `{ search }` | An agent search, and the searches the user made. |
| `skill.install`, `skill.enable`, `skill.update`, `skill.uninstall`, `skill.setup` | `{ skill }`, also `enabled`, `plugin` | Claude Code's skills; with `plugin`, one of a Code Foundry plugin's skills for every thread. |
| `dictation.model.download`, `dictation.model.remove`, `dictation.vocabulary.add`, `dictation.vocabulary.remove` | `{}`, `{ term, misheard? }` | The model dictation uses, and the words it knows. |
| `mcp.reconnect` | `{ thread, server }` | Connects a thread's MCP server again. |
| `app.update`, `app.restart`, `daemon.stop` | `{}`, `{ window? }`, `{}` | Looks for a newer Code Foundry and downloads it; restarts the app, installing a download, or only its `window`; stops the daemon. The last two ask first, as the app does before something is deleted, and the page may end before their reply comes. |
| `plugin.install`, `plugin.enable`, `plugin.update`, `plugin.restart`, `plugin.uninstall` | `{ ref, enable? }`, `{ plugin, enabled? }`, `{ plugin? }`, `{ plugin }`, `{ plugin, purge? }` | Plugins. For an HTML page only: a plugin's view is refused them, as its backend is. |
| `terminal.quick`, `terminal.send`, `terminal.remove` | `{ thread?, open?, run? }`, `{ terminal, run?, text?, keys? }`, `{ terminal }` | A thread's quick terminal; a command line, text or keys typed into a shell; a terminal ended and gone. A plugin's view opens a quick terminal without `run`, and is refused terminal.send: it types nothing into a shell. |
| `artifact.attach`, `page.export` | `{ path, thread, title? }`, `{ path, to }` | A card for files in a thread; a page as one .html file that needs no app. |

What shows something ("settings.open", "theme.open", "mcp.open", "ember.open", "page.open", "app.open") is in `navigation.md`.

- A user-only setting is refused to a view, as it is to a thread.
- A view of an installed plugin is asked nothing beyond what the app asks before something is
  deleted (`theme.delete`, `memory.remove`, `skill.uninstall`, `dictation.model.remove`), which
  `yes` answers. Installing the plugin was the question. An HTML page is asked what a thread is.
- What a plugin's backend may not do, its view may not either: it installs, turns on or off,
  updates, restarts and removes no plugin, itself included, and types nothing into a shell. The
  window says that a page is a view; what the page says does not count.
