# Custom plugin pages

{{cf.provenance}}

Use a page when the interaction needs its own layout or gestures, such as brushing
a range on a chart. Choose per active tab. A settings tab can still use ordinary
nodes. The app keeps the header, tabs, toolbar, footer and a switch back to
**Standard**. The page fills the space between them and handles its own scrolling.

## Pair a document with a standard view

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

## The page contract

- `window.cfView.subscribe(listener)` returns an unsubscribe function. The listener
  gets the latest `{ version, model, actions, state }` when available and on each new
  version. `model` is the JSON value supplied by the plugin. Read `state` defensively.
  Either may be null. A change to the page key or document reloads the page.
- `cfView.remember(value)` saves a small JSON selection or layout in memory for
  the current instance, tab and page key. Keep it below 8 KiB. It can be evicted.
  Keep pointer movement local and save the final selection on drop.
- `await cfView.act(key)` asks to activate one of the keys in `actions` and returns
  whether the plugin took it. Call directly from a click or key press. Only
  enabled, idle event buttons outside forms qualify. The host supplies the event,
  data and context. An old version, missing user input or a pending action can
  decline the request. A timeout also returns false. Check the next model before
  retrying a request with side effects.
- The document runs in a sandbox with an opaque origin. Inline scripts and
  styles, data fonts, and data or blob images work. Put network requests and
  long-running work in the plugin process. There is no Wails or thread-page API.
  The document can disappear whenever the tab leaves the screen.
- The document, model and nodes share the 256 KiB encoded view budget (excluding
  log text). Give the page a unique key and a short title for the switch.
  Page actions are references to existing button keys.

## Design checks

The host updates CSS variables and `color-scheme` live. Start with
`--cf-surface`, `--cf-text`, `--cf-text-muted`, `--cf-divider` and `--cf-accent`.
You control the CSS. Check contrast in light and dark themes and resize from a
narrow pane to full screen. Provide keyboard alternatives to dragging and keep
focus visible. Try switching to Standard and back after changing the selection.
Use `plugintest` with and without the capability. Exercise the document in the
macOS app because a surface shot renders the standard nodes.
