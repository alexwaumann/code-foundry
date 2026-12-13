# Reusing a WebKit view after eviction

A return to a [retained tab](preview-webview-cache.md) still uses its
original document. Reuse only helps on a miss. A visible dashboard and
three hidden PRs still occupy four views in a single pane.

## Handoff

Only a capacity eviction offers the outgoing native view. The shell
removes the old tab's subscriptions and the router detaches its hidden
view, removes the native message handler and retires the mount ID. There
is one handoff per window, shared across all plugins. It expires in 250 ms
or at the next mount, whichever comes first. Memory pressure discards it.
There is no additional pool of subscribed documents. Ordinary close, expiry,
failure, pressure and package revocation do not offer a view.

Reuse requires a matching nonempty package session from the daemon.
Each running frontend installation has one immutable set of files and a
random session. Even a same-version restart replaces it. Neither files,
conversation pages, backend-driven surfaces nor offscreen captures take
part. An older daemon without the field simply gets fresh views.

Each load gets a new SDK channel, document URL and shell ID. The isolated
host world captures the URL at document start. Check that identity in
both directions, including replies already enqueued before eviction. The
replacement never inherits presence, keyboard focus or old pixels. Replace
the current history entry so Back cannot restore the previous document.
If JavaScript fails to start navigation within 250 ms, the router requests
the new URL natively. Only one initial navigation can be accepted.
The existing handshake timeout and Retry control still apply.

## Choosing the limit

On the [direct WebKit fixture](direct-plugin-webkit.md), open PRs 421–424,
then cycle five PRs through those four slots. Each of 60 selections misses.
Measure from native input to matching content on two animation frames,
with 320 ms to settle between selections. Each row is one stress run.
The final memory sample follows ten quiet seconds on PR 421. RSS can
count shared pages more than once.

| Allowed reuses per view | Reused / 60 | Median, ms | p95, ms | Footprint, MiB | RSS, MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| None | 0 | 189 | 198 | 624 | 914 |
| One | 32 | 151 | 198 | 638 | 971 |
| Three | 48 | 124 | 272 | 763 | 1,078 |
| Up to 31 | 60 | 123 | 314 | 617 | 1,252 |

Use **one reuse**. The 32 compatible reloads took 120 ms at the median
and 173 ms at p95. The full run includes the fresh views. More aggressive
reuse improved the median but produced slower outliers and higher RSS.
These are correlated measurements from one Mac. The purpose of the load
limit is to bound retention across navigations. It leaves the three hidden
slots and the subscription grace period unchanged.

With the final guard against stale pixels and the navigation fallback,
a repeat produced 32 reuses again. Median and p95 were 128 and 195 ms
overall, 120 and 129 ms on compatible reloads and 189 and 206 ms on fresh
loads. The settled footprint was 666 MiB and RSS was 966 MiB. The overall
median is particularly sensitive to how many of the 60 loads reuse a view.

Native checks used synthetic PRs, observed the WebKit process IDs and
verified new document identity, history length, empty window name, missing
old DOM and JS globals, correct PR, empty draft and rejected gestures
before a real Refresh click. Separate mounts tested a session mismatch,
an empty session, timeout and ordinary close. Each forced a new view.
The pressure handler released the hidden processes and their watches.
