# Keep active while open

An open dashboard can keep its event feeds and resource watches running
and make new reads after leaving the foreground. A UI 2 frontend-only
plugin requests `background.active` alongside its data groups.

```json
{ "permissions": { "capabilities": ["pr.read", "background.active"] } }
```

The host checks the declaration and consent on the running installation.
The grant alone supplies no data. Hidden views cannot invoke actions,
change preferences, navigate, prefetch diffs or present prompts. A Go
backend remains the choice for independent jobs. WebKit and macOS can
throttle or suspend a hidden document. Reconcile from fresh snapshots
when feeds resume. There is no guaranteed timer frequency.

## Shared budget

Settings → Plugins shows the active and waiting counts for
[HTML artifacts](active-artifact-tabs.md) and each eligible plugin. Turn off its switch to pause all its hidden feeds or change the
background tab limit (0–5, default 3). Both controls persist as user-only
settings. Zero pauses all extended activity. Visible tabs do not count.

- Only a document already open and ready can gain a slot. A tab restored
  in the background waits for its first visit. All panes and spaces in
  the single main window draw from one limit. Switching spaces, folding
  a pane and entering full screen keep the original view bound. If Code
  Foundry adds independent workspace windows, move arbitration above them.
- Already running tabs keep priority. Waiting tabs pause immediately.
  The oldest eligible waiter still in memory automatically gets a freed
  slot. Reducing the limit keeps the earliest admitted tabs first.
- The [ordinary cache](preview-webview-cache.md) still holds up to three
  other documents for three minutes, including paused and waiting tabs.
  Ordinary tabs keep their existing feeds for 15 seconds. After eviction
  revisit a tab to load it again. The default allows at most six retained
  hidden documents and the maximum allows eight, plus any brief native
  [reuse handoff](plugin-view-reuse.md).
- Close, loss of the live package or a crash ends eligibility. Memory
  pressure drops every hidden document, including active ones. Reopening
  uses current data. No plugin in the default installation requests this
  permission.

## Native app checks

A locally installed Activity Monitor listened for settings events in a
separate test home. After a space switch it received changes 19 and 20
seconds later. Pausing it stopped delivery. Increasing the tab limit from
zero restored the feed with a snapshot. The document retained its original
start timestamp over 186 seconds away. Closing the tab, disabling the
plugin and simulating pressure each released a hidden view in separate
checks. The app reopened the monitor after pressure.

## Native sizing run

One visible PR detail plus N previously visited details on one Mac. The
instrumented direct WebKit build used the PR fixture from the
[rendering study](direct-plugin-webkit.md). Each fresh session held the
documents in memory, with all hidden feeds either paused immediately or
kept live through the sample. Each run measured nine seconds at idle and
nine seconds with a synthetic title change on every PR once per second.
We checked watch counts, stable process IDs and host reads. The controls
above were verified separately in the app.

| Hidden | Feeds | Runs | Idle CPU | Busy CPU | Idle MiB | Busy MiB |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 0 | Baseline | 2 | 1.93% | 4.53% | 325 | 335 |
| 1 | Live | 1 | 3.09% | 6.50% | 403 | 432 |
| 3 | Paused | 2 | 2.70% | 5.68% | 560 | 562 |
| 3 | Live | 2 | 2.75% | 10.63% | 559 | 604 |
| 4 | Paused | 1 | 2.65% | 4.75% | 652 | 643 |
| 4 | Live | 1 | 2.65% | 13.67% | 621 | 697 |
| 6 | Paused | 2 | 2.59% | 4.30% | 762 | 776 |
| 6 | Live | 2 | 2.92% | 16.81% | 767 | 858 |
| 8 | Paused | 1 | 3.09% | 5.40% | 898 | 912 |
| 8 | Live | 1 | 3.42% | 19.96% | 929 | 1,039 |

Means of process CPU time as a percent of one core and summed macOS
physical footprint at the end of each interval. Includes the daemon, GUI,
shell content and page content processes. Excludes shared GPU and network
services. Across 13 pressure simulations all 61 hidden content processes
exited and the visible page retained its process and watches.

Keeping a page loaded accounted for most of its memory cost. Delivery
dominated the CPU difference. Three live dashboards added about five
percentage points of one core over three paused dashboards under updates.
Five is a configurable ceiling that keeps three additional warm slots
within the eight hidden documents tested. These short samples estimate
costs for one workload. The count limit cannot cap the CPU or memory of
individual documents.
