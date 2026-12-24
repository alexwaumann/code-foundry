# Lists, storage and external APIs

{{cf.provenance}}

For the code-foundry-pages skill. Contents (grep `^## <name>`): Threads as the sidebar groups
them; Lists with buttons that update live; Page storage, in detail (limits, `onChange`, how long
it lives, a page that was hidden); External APIs: cf.fetch and tokens.

## Threads as the sidebar groups them

What `status` and `statusReason` of a `"thread.list"` row mean to the user. A board should agree
with it:

- **Working**: `busy` (on a turn), or `idle` with reason "waiting" or
  "waiting on ..." (child threads, threads, subagents or shells: it will be woken).
- **Needs you**: `attention` with any reason but finished: a permission, a
  question, a plan to approve, a notification, a woken snooze, an API error.
- **Done**: `attention` with reason finished: a turn ended and the user has not
  looked yet (the sidebar's check mark). Once they look it becomes idle, at prompt.
- **Error**: `error` (interrupted, crashed, or another reason): it stopped mid-turn.
- **Idle**: any other: nothing to do.

Three columns: Running is Working; Waiting on you is Needs you and Error; Done is Done and Idle.
`{sidebar: true}` leaves out what the sidebar does: a thread that another one made, while that one
is there. Leave out the snoozed ones with `snoozed: false`. A `costUsd` with `unpriced` is a lower
bound: say so, never $0.

## Lists with buttons that update live

A change re-draws the list while the user's pointer is on it: a row that moves under the
pointer makes a click act on the wrong one. So:

- keep rows where they are between updates: sort by a stable key (`id`, a creation time),
  or keep the order the rows had and add new ones at the end;
- re-sort (by status, by time) only on a Refresh click, or while nothing in the list is
  hovered or focused (`list.matches(":hover")`, `list.contains(document.activeElement)`);
- each button's handler acts on the id its row was drawn with (`const id = t.id` in the
  closure), never on an index into the latest array;
- a thread that a button archived has left the watch of `"thread.list"` when `cf.invoke` resolves, and
  one that it snoozed too with `snoozed: false`: never take the row out yourself.

## Page storage, in detail

`get(key)` and `keys()` answer at once from the copy the page got with `cf.ready`; `set`,
`remove` and `clear` change that copy at once and return a Promise of the result every call has:
`{ok: true}`, or `{ok: false, code, error}`, and the value is then put back. `too-large`: the storage is
full. `invalid`: the value is no JSON, or the key too long. An untrusted page's storage is empty,
and each write to it answers `untrusted`. Where losing what the user typed would hurt, show `error`.

Save as the user types. A write made in `pagehide` is kept too when the page is closed, reloaded,
hidden or edited, but not when the app quits.

Limits: 256 KiB per page file for everything in it, keys and values as JSON text in UTF-8 bytes.
One value may be any size within that: a list in one key (`s.set("cards", cards)`) is fine, and
a note needs no cap of its own. Only a key's name is limited, to 1 KiB (prefix and `:` included). Every open copy of the page shares one storage: its viewer,
its tabs, the app's other windows, and its own other files opened in its frame.

`onChange(fn)` keeps a copy in step: `fn(keys)` runs once now with every key the prefix holds,
then with the keys (prefix left out) another copy set or removed, or a refused write put back;
`get` already answers the new values. Never for the page's own `set`: draw after it yourself.
It returns an unsubscribe (in React: `useEffect(() => s.onChange(...), [])`). State the page
keeps only in variables is not shared: keep in storage what every copy should show.

**A hidden page is unloaded**: behind another tab or in another space, it stops, and loads
afresh when shown again. So draw everything from storage on load (`draw()` above does), and
keep in it what the user expects back: a draft, the chosen tab or filter. Data fetched from
outside: store the last good answer with its time (`s.set("last", {at: Date.now(), data})`),
draw it at once ("as of 10:42"), then refetch and replace it; on a failure keep it and say so.

**How long it lives**: with the file, by its path. Editing the file in place keeps it. A moved
or renamed file starts empty (the old storage waits 30 days for a file at that path). Archiving
the thread keeps its pages and their storage. Removing it deletes its folder of artifacts and those pages'
storage, unless another thread links one of them: then the folder stays until the last does not
(a page elsewhere keeps its own). The user gets back to a page from its Page link
in this conversation or its tab; a thread can open it again with `page.open <path>`.

```html
<button id="b"></button>
<script type="module">
  await cf.ready;
  const s = cf.storage("counter");
  const b = document.getElementById("b");
  const draw = () => (b.textContent = `Clicked ${s.get("n") ?? 0} times`);
  s.onChange(draw); // now, and after a click in another copy
  b.addEventListener("click", () => { s.set("n", (s.get("n") ?? 0) + 1); draw(); });
</script>
```

## External APIs: cf.fetch and tokens

The frame cannot sign in: SSO and OAuth redirects fail, and it has none of the user's
browser cookies. For an external API (Linear, Jira, Sentry, a company's own) ask the user to
paste an API token into a password field, keep it in `cf.storage`, and send it in a header
with `cf.fetch`; never write it into the file.

`cf.fetch(url, init?)` has the Fetch API's shape, but Code Foundry makes the request, not
the page, so the browser's CORS check never applies. A page's own `fetch` to an API that
does not allow the page's origin fails whatever the token, and most internal APIs do not.

- `init.method` (GET), `init.headers` an object of strings, `init.body` a string, or an
  object sent as JSON with `Content-Type: application/json` unless you set one;
  `init.timeout` in ms (30 s by default, 120 s at most).
- Every answer, whatever its status, is `{ok: true, data}` with `data` `{status, statusText,
  url, headers, text(), json()}`: `headers` a plain object with lower-case names; `text()` and
  `json()` read the body, which came back whole, and answer at once (`json()` throws on a body
  that is not JSON). A 404 is an answer: check its `status`; on a 401 or 403 ask for the token
  again; show the status otherwise.
- With no answer it is `{ok: false, code, error}`, never a rejection: `invalid` (a bad URL, a
  scheme other than http or https, a Cookie, Origin or Host header, a body over 1 MiB, a refused
  host), `unavailable` (no such host, offline), `failed` (TLS, the network, more than 5
  redirects or one to another scheme), `too-large` (an answer over 8 MiB), `timeout`,
  `cancelled` or `untrusted`. Show `error`.
- The app sends no cookies and no Origin, and adds `User-Agent: code-foundry/<version>`
  unless you set one. An Authorization header is not sent on to a redirect to another domain.
- Refused hosts: this Mac's own (localhost, 127.0.0.1, ::1, 0.0.0.0) and link-local
  addresses (169.254.x.x). Private networks (10.x, 172.16-31.x, 192.168.x) are allowed, so
  a company API on the VPN works; a dev server on this Mac only by its LAN address, if it listens on all.
- No click needed: it changes nothing in Code Foundry. A request that changes the service
  (a POST that files an issue) still belongs in a click handler. Fetches count with `cf.run`
  calls: 32 at the app at once, more wait.
- Plain `fetch` still works for an API known to allow any origin (GitHub's does); use
  `cf.fetch` for everything else.
