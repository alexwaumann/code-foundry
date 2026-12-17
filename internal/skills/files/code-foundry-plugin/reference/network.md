# Use the network from a page

{{cf.provenance}}

Plugin pages and trusted self-contained pages load scripts, modules, styles,
fonts, images and media over http and https, and may use `fetch`, `WebSocket` and
`EventSource`, localhost included. A remote script can do all that your page can:
name an exact version, or put the file under `ui/`, which also works offline. Use
`async`, `defer` or a module. A plain script or stylesheet holds up the first
paint until its host answers.

Use `https` and `wss`. macOS refuses a page's plain `http` or `ws` to a public host,
and allows it to localhost and the local network. `cfView.fetch` takes either.

The page's origin is `null`, so a service must allow any origin for a direct
`fetch`, module or font. For one that does not, use `cfView.fetch`. Code Foundry makes
that request, so no CORS check applies:

```js
const r = await cfView.fetch("https://api.example.com/items", {
  method: "POST", headers: { Accept: "application/json" }, body: { name: "x" },
  timeout: 10_000, signal,
})
if (!r.ok) return showError(r.error) // no answer. r.code: unavailable, failed, timeout, cancelled…
if (r.data.status >= 400) return showError("HTTP " + r.data.status) // any status is an answer
render(r.data.json())
```

- `data` has `status`, `statusText`, `url`, `headers` (lower-case names),
  `text()` and `json()`. Answers are text. `json()` throws on other content.
- `body` is a string, a `URLSearchParams` or JSON. 1 MiB out, 8 MiB back, 30 s
  by default and 120 s at most. Eight run at once and the rest wait.
- A call behind another tab fails at once. Reads wait there (`reads.md`).
- No cookies or `Origin` header. This Mac (`localhost`, 127.0.0.1), link-local
  addresses and Code Foundry's own ports are refused. Call a local server that
  allows any origin with plain `fetch`.
- Never put a token in the page's source. `cfView.credentials` keeps one in the
  Keychain (`host-api.md`).

Show the page first, fill it in when an answer arrives, and catch what a direct
`fetch` rejects with. Once a page shows text or a picture, an uncaught rejection
or error leaves it up. The app counts it as a page error, with the message: above
a `plugin dev` page, under a self-contained one, and beside an installed plugin's
**Details**. The page goes to its error state if the failure leaves it empty, or if
a script throws before anything is drawn. Write code as a module: WebKit reports
an error in a classic script only as "Script error."

`--shot` and `--design` fail on any uncaught rejection or error and print it. A
shot waits at most 4 s for remote files and `cfView.fetch`, and does not wait for
direct `fetch` calls.
