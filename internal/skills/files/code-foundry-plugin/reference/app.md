# Read the app itself: settings, plugins, themes, updates

{{cf.provenance}}

How to call a read and a watch, select fields and tell failures apart: `reads.md`. Every field
with its meaning: `code-foundry data list <read> --paths`. What threads used and cost is
`thread.usage`, in `threads.md`.

| Read | Arguments | Gives |
| --- | --- | --- |
| `settings.get` | `{ keys? }` | The values of those settings, or of all. |
| `settings.file` | `{}` | Where the file is, what in it is wrong, what waits for a restart. |
| `settings.schema` | `{ keys? }` | What settings there are: title, type, options, default. |
| `backdrop.list`, `backdrop.read` | `{}`, `{ name, offset? }` | The user's background pictures, and one, 1 MiB at a time. |
| `theme.list`, `theme.get` | `{}`, `{ id }` | The color themes with their colors. `selected`: the user's choice for its scheme. |
| `theme.check` | `{ id }` | Which colors of one of the user's themes are hard to read. |
| `plugin.list`, `plugin.get` | `{}`, `{ name }` | The installed plugins: version, state, commands, surfaces, wakes. |
| `plugin.logs` | `{ name, limit?, before?, after? }` | The end of a plugin's log. |
| `plugin.environment` | `{ name? }` | What plugins add to new threads. |
| `plugin.installs` | `{}` | How far each install and update of a plugin is. |
| `plugin.browse` | `{}` | What the registries offer. |
| `notification.list`, `notification.get` | `{ closed?, after? }`, `{ id }` | The bell. With `closed`, also a page of that many closed ones, the latest first: `closed` is `{ items, more, total, next? }`, and `next` given back as `after` reads the page that follows. |
| `skill.installed`, `skill.registries`, `skill.search` | `{}`, `{}`, `{ query?, kind?, tier?, limit?, offset? }` | Claude Code's skills, its marketplaces and what they offer. |
| `update.get` | `{}` | Whether there is a newer version, and how far its download is. |
| `daemon.version`, `daemon.capabilities` | `{}` | Which version runs. Its commands, pages, panels and skills. |

All can be watched but `backdrop.read` and `daemon.version`.

A list and the read of one have the same record, so a row can be a component that watches its own:

```tsx
function PluginRow({ name }) {
  const { data } = useResource("plugin.get", { name }, { select: ["displayName", "state", "updateVersion"] })
  return <li>{data?.displayName} {data?.state === "running" ? "runs" : "is off"}</li>
}
```

- **Name the settings you need.** A watch of `{ keys: ["appearance.theme"] }` hears of no other.
  A value is JSON of the setting's `type`: `true` for a `bool`, `14` for an `int`, an array of
  texts for a `list`, else a text. `keybindings.<command>` is there while the command is, so a
  plugin that stops can make it `not-found`.
- **No read gives a secret.** A setting that holds one has `hidden` and `set` and no value.
  `plugin.environment` has the names of variables. What plugins keep in the Keychain is nowhere.
  A log is what the plugin wrote, so never log a token.
- **A log** has its newest `limit` lines as `items`, oldest first. `before` is there while there
  are older ones: pass it back as `before` for those, and `after` likewise for newer ones. A watch
  gives the newest again at most ten times a second. `seq` starts at 1 again with the daemon.
- **What moves often:** `plugin.installs` and `update.get` during a download, at most ten times a
  second.
- `skill.search` gives what the app read last, which it does about once an hour. `plugin.browse`
  reads a registry again if the last time was more than an hour ago.
