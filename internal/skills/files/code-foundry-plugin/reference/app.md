# Read the app itself: settings, plugins, themes, updates

{{cf.provenance}}

How to call a read and a watch, select fields and tell failures apart: `reads.md`. Every field
with its meaning: the types; `code-foundry command list <read>` names them. What threads used and cost is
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
| `command.list` | `{ command?, kind?, menu?, thread?, repo?, number? }` | The actions and reads a page may call, by name; with `command`, one in full: its arguments and fields. With `menu`, what **Plugins ▸** offers a thread or a pull request (`views.md`). |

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
