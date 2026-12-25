# code-foundry-plugin-minimal

A [Code Foundry](https://github.com/alexwaumann/code-foundry) plugin: one command that
answers with a greeting and a **Minimal** tab in each thread's side panel with a counter.
(Say in a sentence or two what the plugin does and for whom.)

## Install

```
code-foundry plugin install minimal                         # from a registry you configured
code-foundry plugin install <owner>/code-foundry-plugin-minimal   # straight from the latest release
```

Code Foundry asks once before it adds the plugin, which can read your files and runs programs as you.

## What it adds

| | |
|---|---|
| `code-foundry plugin minimal hello [name]` | "Hello, name!" (palette: *Say Hello*) |
| **Minimal** tab (each thread's side panel) | the thread's name, when the tab opened, and a counter with Count and Reset |

## What it touches

Nothing outside its own tab. (Say in the user's words what the plugin does on their behalf:
"posts a notification when a thread's tests fail". Say what leaves the Mac, if anything.)

## How it works

The packaged HTML in `ui/` receives the count and the tab's thread through `cfView.subscribe`,
and watches the thread's name itself with `cfView.watch`.
The Go backend publishes a page model and the available actions with
`Host.UpdatePage`. Reset becomes available after the first click. The same
actions work in Details and from `code-foundry plugin act`. Set count sends
an object to the executable with `cfView.request`. The handler validates it,
publishes the new count and replies with the previous value.

## Development

```
code-foundry plugin install "$PWD" --watch --yes  # link it; build and restart on every edit
make test                                         # plugintest
code-foundry plugin check minimal status --thread <id> --model --json
code-foundry plugin act minimal status count --thread <id>
code-foundry plugin act minimal status --thread <id> --request set-count --args '{"count":42}' --json
code-foundry plugin logs minimal --limit 50
```

CI runs `make check` (vet, race tests) on each push and pull request. A release: bump
`version` in `plugin.json` (and `version` in `main.go`), commit, tag `v<version>` and push
the tag; `.github/workflows/release.yml` runs `make release`, which tests, checks the tag,
builds the tarballs and publishes them with their `checksums.txt`.

Without the workflows (no runner yet), run the same steps by hand:

```
make check                                        # before each push
git tag v0.2.0 && git push origin main v0.2.0
make release DRY_RUN=1                            # tag check, tests, tarballs; no publishing
make release                                      # the GitHub release, then dist/minimal.json
```

(Keep the paragraph for the path this repository uses and delete the other.)

## License

(The license you chose, if any.)
