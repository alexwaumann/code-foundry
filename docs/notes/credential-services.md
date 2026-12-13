# Read a JSON API using a saved bearer token

UI 2 plugin pages and [verified HTML artifacts](artifact-credentials.md)
can connect a named credential to one HTTPS origin. The token goes from
the native secure field to Keychain. The daemon adds the Authorization
header. The SDK receives the HTTP status and parsed JSON.

After the first `cfView` snapshot, wire a button to `connect`. Pass an
origin without a trailing slash. Call `fetch` with an absolute URL.
Both support an optional final `AbortSignal`.

```js
const { credentials } = window.cfView
const key = "tracker-token"
const origin = "https://api.example.com"

async function refresh() {
  const result = await credentials.fetch(key, origin + "/v1/releases")
  if (!result.ok) return showError(result.error)
  const { status, body } = result.data
  if (status === 200) renderReleases(body)
  else showError("Service returned HTTP " + status)
}

connectButton.onclick = async () => {
  const result = await credentials.connect(key, origin)
  if (result.ok) await refresh()
  else if (result.reason !== "cancelled") showError(result.error)
}

const state = await credentials.status(key)
if (state.ok && state.data.origin === origin) await refresh()
```

## What the user approves

- The sheet shows the owner, key, service and existing backend access.
  Enter the bearer token without the `Bearer ` prefix. Saving allows
  GET requests to **any path on that origin**, including queries.
  Use a dedicated, least-privilege token and a service you trust with it.
  The service sees the token and controls the data returned to the page.
- Setup requires a fresh gesture in the visible document. Cancel leaves
  the previous entry intact. A page cannot attach a service to a saved
  value silently. Connecting an existing key requires entering a new value.
  The ordinary `configure` editor saves a key without a service.
- Review the destination and remove the key under **Settings → Plugins →
  Secrets** or the artifact's **Permissions**. Service use grants no raw
  read or replacement access. A Go backend's own secrets permission and
  [explicit sharing](credential-sharing.md) remain independent.
- An approved read needs no new prompt. A hidden tab can start a read only
  with **Keep active while open** and a slot in the shared limit. Switching
  tabs dismisses any open Permissions panel and pending removal. A capture
  cannot start one.

## Transport and lifecycle

Use a lowercase ASCII hostname with an optional nondefault port. The host
checks the exact authority before reading Keychain. The daemon uses the
[guarded dialer](bridge-fetch.md) and a single round trip. No redirects,
ambient cookies, user-defined headers or request bodies. The limit is eight
in flight per owner, 12 seconds including the queue, 8,192 bytes per URL
and 512 KiB of decoded JSON per response. JSON error responses carry their
HTTP status. HTTP 204 returns a null body. Invalid responses, redirects,
transport failures and unavailable credentials return `ok: false`.

Response headers and underlying errors stay out of the page. Direct echoes
of the token in the body, including JSON string escapes, fail the request.
A service could still encode or transform a secret, so choose the service
as carefully as the page. Use the host editor for rotations. Changes made
directly in Keychain Access bypass the host's metadata.

The daemon checks the binding and grant again after queueing and before
releasing the response. Revocation discards late results. It cannot recall
a request already sent or data a page received earlier. Plugin grants are
tied to the installation source and reset on uninstall and before any key
write, including a shared replacement. A failed write can require reconnecting.
An artifact grant references the immutable Keychain item and survives
verified edits with its artifact. Neither store persists request history.
