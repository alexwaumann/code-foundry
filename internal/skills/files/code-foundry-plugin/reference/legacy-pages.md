# Maintaining UI 1 pages

{{cf.provenance}}

See `pages.md` for new pages and migration to UI 2.

## UI 1 only — legacy executable pages

Keep `exec` and add an `entry` only to panels that need it. For example, one
plugin can offer a standalone board, a linked view with its own document, and
a host-rendered view.

```json
{
  "exec": ["bin/builds"],
  "surfaces": [
    {"id":"board","title":"Builds","scope":"global","entry":"ui/board.html"},
    {"id":"run","title":"This run","scope":"thread","entry":"ui/run.html"},
    {"id":"history","title":"History","scope":"global"}
  ]
}
```

Register a Go surface factory for each ID. The board opens without a thread.
The run factory gets the linked thread in `open.Context.ThreadID`. The process
publishes the model and handles events. Only frontend-only pages get direct
event feeds and host calls. For an executable, use the Go SDK for those calls
and publish just the data the page needs.

For a fully custom body check `h.HasCapability(ui.PackagedPageCapability)`.
This helper creates the standard title and controls for you. Keep keys
`page-title` and `page-controls` free.

```go
retry := ui.EventButton("retry", "Rerun #"+build, "rerun").WithData(build)
v, err := ui.NewPackagedView("results", "Results", map[string]string{"build": build}, retry)
if err != nil { return err }
return h.UpdateView(open.Instance, v)
```

Use `cfView.subscribe(callback)` or `useView<Model>()` in the document.
Call `cfView.act("retry")` from a click. The handler gets `rerun` and the build
ID in `act.Data`. The browser can only choose among the enabled event keys.
Publish the next model with the same page key to keep the document mounted.

For a full standard layout, build the nodes yourself and attach
`ui.NewPackagedPage("results", "Results", model, "retry")` to `v.Page`.
The button with key `retry` must already be in that view. Omit `Page` on other
tabs to use host components. Hello's Runs tab uses this pattern.

Keep compiled HTML, styles, scripts and images under `ui/` using the file
rules above. With `--watch`, changes confined to this tree reload the files
in a running plugin. Invalid packages leave the last good snapshot in place.
For a separate frontend build, run your bundler in watch mode outside the
plugin folder and write its output into `ui/`. A change elsewhere in the
watched folder, including `plugin.json`, runs the backend build and restart.
Include the executable and the public tree in the release.

## UI 1 only — inline HTML and a standard view

Keep the useful data and actions in `Nodes`. The user can choose Standard at any
time. Older clients, surface shots and hosts without the native renderer use the
nodes. Send a single self-contained document with inline CSS and JavaScript.
Bundle it with the plugin. Keep the HTML constant across updates and send data
separately. Never interpolate model strings into source or put secrets in a view.

In Go, import `_ "embed"` and `github.com/alexwaumann/code-foundry/pluginsdk/ui`.

```go
//go:embed build.html
var buildHTML string

func buildView(canPage bool, build string) (ui.View, error) {
    retry := ui.EventButton("retry", "Rerun #"+build, "rerun").WithData(build)
    v := ui.View{Nodes: []ui.Node{ui.NewActions("actions", retry)}}
    if canPage {
        page, err := ui.NewPage("build", "Build", buildHTML, build, retry.Key)
        if err != nil {
            return ui.View{}, err
        }
        v.Page = page
    }
    return v, nil
}
```

Pass `h.HasCapability(ui.PageCapability)` as `canPage`. The capability
`view.page.v1` means the daemon accepts pages. It does not promise that a
particular client will show one. Handle the usual click event named `rerun`
in the plugin, with the build ID in `act.Data`. Publish a new view for new data.

A minimal `build.html` can use the injected client directly.

```html
<style>
  body { margin: 16px; font: 13px system-ui; color: var(--cf-text) }
  button { font: inherit; color: inherit; background: transparent;
           border: 1px solid var(--cf-divider); border-radius: 6px; padding: 4px 9px }
  button:focus-visible { outline: 2px solid var(--cf-accent) }
</style>
<button disabled>Rerun</button>
<p role="status"></p>
<script>
  const retry = document.querySelector("button")
  const status = document.querySelector("p")
  let enabled = false
  cfView.subscribe(({ model, actions }) => {
    retry.textContent = "Rerun #" + model
    enabled = actions.includes("retry")
    retry.disabled = !enabled
  })
  retry.onclick = async () => {
    retry.disabled = true
    status.textContent = await cfView.act("retry") ? "Request accepted" : "Request declined"
    retry.disabled = !enabled
  }
</script>
```
