# Plugin tools: what a trial by new users found

Fixes from journeys where agents played a plugin's author and its user.

## What changed

* **A typo in a watched `plugin.json`** (`plugin dev --watch`). The watch took its build
  command from the manifest it could not read and fell back to `make build`, which a plugin
  of only pages does not have. It now keeps the last manifest that loaded (`entry.loaded`), so a
  mended file reloads. A build that failed before a daemon restart is not shown after one that
  works, and the log says "not restarted: <why>" when the manifest was refused.
* **One unknown word broke `plugin list`**. An enum the daemon does not know is now that
  plugin's own failure (state `failed`, the reason in the note), not an error for the list.
* **`plugin update` said all is up to date** while plugins needed an update to run. It names them.
* **A name kept by an uninstalled plugin.** Settings now asks "Replace Plugin" where the
  daemon only refused. It is a second-stage confirmation of `plugin.install` and `plugin.dev`
  (`internal/command/plugin_takeover.go`), so the CLI asks in a terminal too. `--yes` does not
  answer it, since it deletes the other plugin's data, secrets or consent: without a terminal
  the command exits 2 and names `--force`.
* **The secrets list in Settings** re-reads when the plugin changes; setting or deleting a
  secret publishes the plugin.
* **"failed precondition:"** and the like are cut from an install's failed step (`plainWords`).
* **`/` before Claude ran** lists the app's and the enabled plugins' skills under "Skills"
  (`ListSkills` with `include_app`). They go in as plain text: a tag names a project or the user.
* **`/` in a stopped thread** leaves out a plugin's skill whose folder is gone. The skill is
  marked when Claude reports it, because the name alone does not say whose it was.

## Gotchas

* Commands saved before this version have no mark: an already stopped thread offers a removed
  plugin's skill until it next runs. A migration was not worth it.
* Claude names a plugin's skill `claude:<name>` (after the folder) when a project or user skill
  has the same name; `/name` is then the other one (`markPluginSkills`).
* The composer asks for skills again only when "/" is typed after a plugin's skills changed.
* `ConnectError` overrides `Symbol.hasInstance`: every ConnectError is an instance of a
  subclass of it. The mock marks a takeover with a field.
* The `checkout.skills` page operation still leaves plugins' skills out, as its doc says.

## Checked

On a scratch daemon, with the CLI and the page in WebKit: the typo and its mending for a plugin
of pages and for one with a backend, the list meanwhile, the takeover declined and accepted,
its refusal without a terminal, a secret forgotten with the list open, `/hel` in a new thread.
The stopped thread and the stale build after a restart are covered by Go tests only.
