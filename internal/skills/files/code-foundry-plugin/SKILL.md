---
name: code-foundry-plugin
description: "Build, debug and publish a Code Foundry plugin. Use for packaged HTML, CSS and JavaScript, Go plugins, tabs, commands, event subscriptions, plugin.json, cfView, pluginsdk, pluginsdk/ui or plugintest, for the code-foundry plugin dev, logs, surface or act commands, or for a plugin registry."
---

# Building a Code Foundry plugin

{{cf.provenance}}

Use `uiVersion: 2`. Standalone (`global`) and linked (`thread`) surfaces can
coexist. Read `reference/pages.md` before building a page.

- **Frontend only.** Start with `code-foundry plugin new <name> <dir> --template checklist`
  for HTML, CSS and plain JavaScript or use `--frontend` for React. Use the
  public SDK for host data and operations. React and TypeScript
  are optional. Prefer `@cf/ui` controls when using React.
- **Frontend with a backend.** Add an executable for external integrations,
  credentials, commands and long-running work. The default starter uses
  Go ({{cf.version}}) and a packaged frontend. Publish data and available
  operations with `Host.UpdatePage`. Backend-only plugins omit surfaces.

## Read only what the task needs

| To | Read (in `reference/`) |
|---|---|
| Declare commands, surfaces, `when` | `manifest.md` |
| Find an icon name (search, do not read) | `icons.md` |
| Build a page, migrate an older layout | `pages.md` |
| Read, show or open files | `files.md` |
| Draw the File or PR tabs | `views.md` |
| Open tabs, PRs, links, terminals, stage text | `navigation.md` |
| Use the network | `network.md` |
| Show Git, diffs | `git.md` |
| Maintain UI 1 | `legacy-pages.md`, `primitives.md`, `nodes.md`, `forms.md`, `ui-layout.md` |
| Call the host: `h.Log`, `h.DataDir`, Invoke, notifications, context facts, session env, secrets, toasts | `host-api.md` |
| React to daemon events | `events.md` |
| Let agents wait on the plugin | `wakes.md` |
| Run its own Claude threads or terminals | `owned.md` |
| Debug the wire: lifecycle, errors, timeouts, crashes | `protocol.md` |
| Test, drive the daemon, review layout and accessibility with `--design` | `testing.md` |
| Release, runners, the registry | `publishing.md` |
| Look up a CLI flag or a host command | `cli.md`, `host-commands.md` (threads, views: `host-commands-thread-view.md`) |

`example/` contains the backend starter and its HTML page.
Use `go doc github.com/alexwaumann/code-foundry/pluginsdk` for the Go API.

## Before changing a plugin

If it has surfaces but omits `uiVersion` or declares 1, see the migration
steps in `reference/pages.md`. The Go component schema is deprecated. Keep
working layouts intact until the new page covers their behavior.

Check its code against `reference/removals.md` (`code-foundry plugin removals`). For each
deprecated or retired call it uses, tell the user plainly which call, since when and what
replaces it, and offer to move it to the new path as part of the work.

## The executable workflow

1. **Scaffold** under the home directory (ask where the user keeps code), with Go 1.24+:
   `code-foundry plugin new <name> <dir> --owner <github owner>` makes
   `<dir>/code-foundry-plugin-<name>` from the example, named, with the module (up to 5
   minutes). Fill in the README; ask which Actions runner to use (`publishing.md`, "Runners").
2. **Manifest**: edit `plugin.json` (`manifest.md`). An enabled plugin may use the whole
   API: there are no permissions to ask for.
3. **SDK**: `plugin new` pins this build's; an existing plugin takes it with
   `go get github.com/alexwaumann/code-foundry/pluginsdk@{{cf.sdkPin}}`.
4. **Serve**: in `main.go`, `pluginsdk.Serve(pluginsdk.Plugin{...})` with a handler for each
   manifest command (`Commands`, by name) and surface (`Surfaces`, by id), plus `Init`,
   `OnEvent` and `Shutdown` as needed.
5. **Run**: `code-foundry plugin dev "$PWD" --watch --follow=false` builds (`make build`)
   and restarts it after source edits. Edits to `ui/` files reload
   the page in place (`reference/pages.md`).
   The first time it prints a question (what is enabled and from where) and exits 2: show
   the user that text and re-run with `--yes` once they say yes. Later edits never ask again. `plugin list` must say
   `running (dev, watching)`.
6. **Check** stderr, refusals and page errors with `code-foundry plugin logs <name> --lines 50`.
   Drive `plugin <name> <command>`, `plugin surface` and `plugin act`
   (`reference/testing.md`). Inspect pages with `--model --json` and
   check schemes and widths with `--design <new-dir>`.
7. **Test**: `go test ./...` with plugintest: every command and current action. Check the
   page model and that withdrawn operations are absent.
8. **Publish** (`publishing.md`): only after asking the user, since it goes out under their
   name. List it only in a registry they configured, never a default.

## Rules Validate does not catch

- **Commands.** Make reusable backend operations manifest commands
  for people and agents. Keep local interactions in the document.
- **Confirm** remote or side-effecting commands (cancel CI, deploy, delete, sign out) with
  `confirm` text. Work that is cheap to redo needs none. Say `yes` to one only
  after the user's own clear step (`host-api.md`).
- **Secrets** stay in the host's credential store. Read them from the
  backend with `h.Secrets().Get`. Keep them out of models, logs and arguments.
- **Handlers**: requests run concurrently, so guard state with a mutex; notifications run in
  order on one goroutine, so `OnEvent` returns quickly; none run before `Init` has returned.
- **Tools**: the plugin's environment is minimal, so run the user's own tools through
  `$SHELL -lc "<cmd>"`. stdout is the protocol; `h.DataDir()` is its state folder.
