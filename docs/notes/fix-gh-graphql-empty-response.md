# fix(gh): a 2xx answer that is not JSON is the network

A user saw `github graphql: decode response: unexpected end of JSON input` on the Pull
requests page after opening the laptop; it stayed until the app was restarted.

## What happened

- `unexpected end of JSON input` is `encoding/json` on an empty or cut-off body. The
  transport reported no error and the status was 2xx, so the body came back whole from
  whatever answered: on a laptop just woken, a proxy or VPN that is not up yet, not GitHub.
- `parseGraphQLResponse` returned that as an unclassified error. An unclassified poll error
  backs off on the poll's own counter (`pollFailures`, from `PollInterval` doubling to
  `MaxBackoff`, 15 minutes), and wake recovery (commit 4fc5c40c6, 2026-11-25) only clears a
  pause whose error is `ErrNetwork`. Since that change the store also polls at once on
  wake, which is exactly when the network is least ready. So the first poll after wake
  failed, added to a count the failed polls before sleep had already raised, and the
  error stayed on the page for up to 15 minutes. A restart starts the count at zero.

## Decisions

- A 2xx `/graphql` body that does not parse as JSON is `ErrNetwork`, with the status and
  byte count in the message. It then pauses on the network backoff (15s first), and the
  next wake clears it. For a mutation this reads as "outcome unknown", which is true: the
  request may have reached GitHub.
- JSON that parses but has no `data` stays unclassified: that is GitHub answering.
- `onWake` zeroes `pollFailures`. What failed before sleep says nothing about now.
- REST bodies are not checked here: raw diffs and files are not JSON, and the JSON ones
  fail in their own decoders.

## Not known

Which hop produced the empty body. The daemon log of that machine has no line for it at
warn level beyond `gh poll failed`; the debug `github http` line (status, bytes, proto)
would say.
