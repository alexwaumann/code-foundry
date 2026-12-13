# Keeping recent frontend plugin tabs warm

A user returning to the same PR shouldn't have to start WebKit again.
In the [first comparison](preview-benchmark.md), Preview missed all
76 changes of tab at 110 ms intervals. Retaining the document fixed that
specific problem in this test. The cost is mostly memory. Keep Original
as the default while the product decision is open.

## What changed

- The [window cache](../../gui/frontend/src/shell/pageCache.ts) retains
  **three hidden documents** across panes. A visible tab never takes a slot.
  This fits a dashboard and three PRs when one of the four is visible.
  Hiding a fourth document evicts the one least recently used. Returning
  to a tab promotes it before trimming, even if it was the oldest.
- Only a ready, bound frontend-only plugin document in a mounted pane
  qualifies. This includes third-party plugins. Files, conversation pages,
  screenshots, executable-backed surfaces, threads and terminals keep
  their existing lifetimes. Closing or moving the tab, unmounting its pane,
  losing the provider, a new package or a failed document discards the old
  mount. A lifecycle watch stays attached so revocation still reaches the
  shell. Tab state and the mount's lifetime are separate.
- On a switch, the shell makes the old subtree inert, removes the cutout
  and hides the native view without resizing its viewport. The router
  releases keyboard focus and invalidates gestures. The shell stops
  probing, drops prefetch hints, cancels pending interactive requests
  and rejects new one-shot calls, shortcuts and preference writes.
  Cancellation cannot undo an action the daemon already committed.
- [Existing subscriptions](../../gui/frontend/src/components/plugin/pageStreams.ts)
  continue for **15 seconds** after hiding. A quick return cancels the
  timer. A longer absence stops the resource and event streams. On return
  the same document can display its previous state while the streams
  reconnect with the same subscription IDs and the normal binding and
  permission checks. New watches wait for visibility. One-shot reads
  already in flight may finish. No replay of missed events is promised.
  WebKit controls throttling of page JavaScript independently.
- After **three minutes** continuously hidden, release the document.
  A macOS memory warning or critical pressure drops all hidden entries
  immediately. Both limits are independent of the data grace period.
  These are policy choices, not measured universal optima. The slot
  limit bounds the number of documents. Actual bytes depend on content.

## Time to content

Milliseconds from AppKit input to the content marker. Each cell gives
the median and p95 over 20 returns after warming both tabs. The last
column counts intermediate selections that showed the correct content
before the next input in four bursts of 20 clicks about 110 ms apart.

| Provider and policy | Dashboard | PR | Rapid switches |
| --- | ---: | ---: | ---: |
| Original | 60.6 / 63.4 | 51.6 / 54.5 | 76/76 |
| Preview with retention disabled | 230.5 / 235.6 | 233.6 / 240.7 | 0/76 |
| Preview with immediate pause | 69.7 / 73.2 | 72.3 / 75.3 | 76/76 |
| Preview with 15 s grace | 69.7 / 73.8 | 70.7 / 75.7 | 76/76 |

The grace policy cut the median PR return by 163 ms (70%). It still
trailed Original by 19 ms. The native router unhid the existing dashboard
and PR at medians of 26.5 and 26.6 ms. The content marker waits for
frames in the resumed page. Each retained tab reused one WebKit content
PID across all 20 returns. With retention disabled each return used a
different PID. The later [compatible reload](plugin-view-reuse.md) addresses evicted tabs.

Pausing immediately produced 40 instrumented service reads across 40
ordinary returns. The grace period produced one forced dashboard read
and no subscription reopenings during the same sequence. That difference
and having fresh data on a quick return justify the short grace period.
There was little difference in frame timing between these two policies.

With #421 selected after opening #422, #423 and #424, opening #425 evicted
#422. Returning to #423 and #424 hit the cache. Going back to #422 cost
238 ms. The four misses in the nine-switch eviction test took 214–238 ms.
One of the five hits took 154 ms, the others 59–69 ms. A hit does not
guarantee a frame deadline. A separate native check confirmed that
Activity remained selected across a round trip to the dashboard in the
same WebKit process.

## How much background work is reasonable?

One PR stayed visible. Each slot held another distinct PR. Footprint is
the sum of macOS physical footprint for the tracked processes in a
single growing session with all subscriptions live. The other columns
come from independent fresh sessions. Pairs are **paused / live**.
CPU is a percentage of one CPU core. A dash means the load case was
not measured at that size.

| Hidden | Footprint MiB | RSS MiB | Quiet CPU % | Updating CPU % | Detail reads in 8 s |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 403 | 529–539 | 2.32 | 4.83–6.69 | 8 |
| 1 | 529 | 636 / 635 | 2.24 / 2.82 | — | — |
| 2 | 642 | 726 / 729 | 2.90 / 2.82 | — | — |
| 3 | 762 | 840 / 832 | 2.40 / 2.49 | 5.33 / 11.30 | 8 / 32 |
| 4 | 882 | 902 / 916 | 2.49 / 2.98 | 5.33 / 13.14 | 8 / 40 |
| 6 | 1,125 | 1,100 / 1,080 | 2.32 / 3.31 | — | — |
| 8 | 1,376 | 1,262 / 1,263 | 2.82 / 2.98 | 4.35 / 21.13 | 8 / 72 |
| 12 | 1,871 | 1,613 / 1,600 | 2.98 / 3.07 | 5.96 / 25.90 | 8 / 104 |

- Each additional PR cost about **120 MiB of physical footprint** in the
  growing session. Three added 359 MiB and eight added 973 MiB. Stopping
  subscriptions barely affected summed RSS. Releasing documents is what
  recovers memory. Footprint varies even at a given count. A second
  session sampled just after filling three slots reached 928 MiB total.
- Quiet listeners were cheap here. No detail reads occurred during any
  12-second quiet window. Differences of a few tenths of a percentage
  point are too small to rank reliably from these short samples.
- Updating every PR once a second is deliberately busy. Subscriptions
  to distinct PRs caused additional serialization, delivery and rendering.
  The cost would depend on the rate and size of actual updates. The
  shared producer can serve multiple views of the same resource.
- The native pressure handler was invoked directly after filling twelve
  slots. At the next sample 2.2 seconds later the same visible process
  remained, all twelve hidden processes had exited, only the visible
  viewer and detail watches remained and footprint was 427 MiB. This
  tests the handler without forcing system-wide memory pressure.

## Returning to changed data

A separate run used the actual three-slot policy. After hiding #422,
the fixture changed its title. During the grace period that new title
was present at the first marker, 74 ms after selection. The second time,
after the grace period, the previous title was visible at 61 ms. The new
title arrived at 110 ms from selection. This single pair shows why time
to content and time to fresh data must be measured separately.

After 15 seconds with no switches only the visible detail and viewer
subscriptions remained. Over a 30-second quiet window CPU averaged
2.29% of one core. Repeating the eight-second update workload used
4.83% and eight detail reads. The two untouched documents expired
after three minutes while the more recently visited one remained warm.

## Measurement notes

See the [observations](../benchmarks/preview-webview-cache.csv) and
[first evaluation](preview-benchmark.md#how-to-interpret-the-numbers).
The machine was an Apple M3 Pro with 36 GiB, macOS 27.0.1. The production
frontend and Wails GUI ran at 1851 × 1162 CSS pixels, 2× scale, in an
isolated home with Preview 0.7. The same tab strip contained the dashboard
and synthetic PRs #421–433 in northstar/atlas. Disposable native and
daemon probes supplied local GitHub service responses, logged reads,
watch opens and closes, identified the WebKit processes and allowed a
test-only override of the three policy values. No live GitHub requests,
credentials or user's workspace data were needed. The measurements do
not estimate GitHub traffic or battery life.

- Each switch series used a fresh app and daemon. After a warmup pair,
  the driver alternated tabs, settling for 320 ms after each result.
  An isolated script checked for the target dashboard rows or PR heading
  and discussion, then confirmed the DOM was still present on the next
  animation frame. On a reused document the native unhide triggered the
  check. This measures an opportunity to display content, not physical
  presentation, full rendering or data freshness. P95 uses nearest rank.
  The switch read count includes service reads from dispatch to 300 ms
  past the marker. Rapid samples include the last selection in each burst,
  excluded from the 76 inter-input deadlines. All final selections arrived.
- The capacity sweep set the hidden lifetime to five minutes and the
  subscription grace to either zero or three minutes, long enough for
  the entire sample. Each size and policy ran once, with a zero-slot
  run at each end. Idle and update windows used the change in process
  CPU time from `ps` over elapsed wall time. The driver checked for input
  every 110 ms in all runs. The update fixture published one change per
  PR per second. The CSV records actual durations, watch counts, reads
  and separate totals for parked WebKit content.
- The GUI, daemon, shell WebKit content and each mounted plugin WebKit
  content process were counted. Separate GPU and networking processes
  were excluded. Summed RSS can double-count shared pages. The second
  memory run sampled `ri_phys_footprint` with `proc_pid_rusage` about
  three seconds after returning to #421 at each size. The two measures
  have different accounting and should not be added together.
- Repeating the experiment requires equivalent temporary instrumentation.
  Only the policy and lifecycle behavior ship. Results cover PR Overview
  and dashboard switches on one machine. Large diffs, animated third-party
  pages, many active panes, long sessions and real network delays could
  change the tradeoff considerably.
