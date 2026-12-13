# Pull Requests Preview 0.7 evaluation

**Recommendation — keep the original PR views as the defaults.** The
frontend-only plugin can drive real review workflows through public APIs.
Once the document is open, changing the selected section and scrolling
the conversation are responsive. Returning to a tab is the problem.
Going from the dashboard to a PR and back adds about 345 ms across the
two median returns. A reviewer pays that cost repeatedly.

The product decision is open. This evaluation changes no provider defaults,
legacy plugin behavior or other features.

## Follow-up on manual refresh in Preview 0.9

The following is a separate local macOS run on the direct WebKit build,
after adding immediate refresh delivery. Other tables below describe the
earlier architecture. The daemon publishes the successful command's
detail to the authorized watch and still processes normal change events.

| Notification | Original median / p95 | Preview median / p95 |
|---|---:|---:|
| Immediate | 42.8 / 58.9 ms | 53.0 / 59.3 ms |
| Delayed 110 ms | 43.1 / 52.5 ms | 52.9 / 59.3 ms |

Twenty observations per cell across four launches in Original, Preview,
Preview, Original order. Each launch measured ten immediate refreshes
and ten delayed ones. The interval started at the native input and ended
when the changed title was visible, excluding the Original menu open.
The synthetic service omitted GitHub network latency. No delayed Preview
sample exceeded 61 ms. These timings cover the refresh change only.
The later workflow checks did not repeat the full performance matrix.

## Time to visible content

All values are milliseconds. Lower is faster. These are 20 samples per
cell in the same production-mode macOS app with a synthetic GitHub service.
The [method](#how-to-interpret-the-numbers) explains the timing boundary.

| Operation | Original median | Preview median | Original p95 | Preview p95 |
| --- | ---: | ---: | ---: | ---: |
| Launch and restore the selected PR | 633.2 | 770.5 | 637.0 | 786.3 |
| Return to the dashboard tab | 58.8 | 225.8 | 61.0 | 230.4 |
| Return to the PR tab | 49.9 | 228.2 | 53.7 | 235.1 |
| Overview to Activity within the PR | 35.8 | 34.1 | 38.8 | 37.8 |
| Activity to Overview | 39.1 | 32.0 | 41.9 | 35.9 |
| Refresh with immediate notification | 44.6 | 43.9 | 63.3 | 53.7 |
| Refresh with notification delayed by 110 ms | 47.2 | 147.6 | 56.8 | 162.7 |

Refresh begins at the Refresh action. Opening the original's menu is
excluded. Preview has a direct button. The first fixture delayed the
change event by 110 ms. The [original](../../gui/frontend/src/stores/prPanel.ts)
can render the returned detail directly. Preview waits for the change to
arrive through its [subscription](../../internal/store/plugin/resources.go).
Repeating with immediate publication removed the apparent refresh penalty.
The delayed run illustrates sensitivity to notification lag. It does not
estimate how late a live service will publish an event.

### Local service traffic

Both versions issued the same instrumented dashboard, detail and diff
reads in these samples. Each launch produced three dashboard reads,
one detail read and one diff warmup. A dashboard or PR return produced
one read of that resource. Switching sections produced none. Each refresh
produced one forced detail read and a normal read following notification.
Those last two reads occurred even when the original had already rendered
the forced response.

These counts cover dispatch through 830 ms after the launch marker, 330 ms
after a tab return, 200 ms after a section change and 450–490 ms after a
refresh. They exclude later renewals, other endpoints and hover-to-open
prefetch. Three startup dashboard reads warrant a look on both paths.
The experiment cannot rule out duplicate upstream polling.

## What changes when switching tabs

The cost follows the document lifetime. Every one of the 40 measured
Preview returns across the two tabs created a new WebKit content process.
The isolated script started a median 101 ms after dispatch on dashboard
returns and 102 ms on PR returns, before it could observe rendered content.
Within a PR, Overview and Activity reused the same process. The original
ran these views in the existing shell. Both implementations used one local
data read per ordinary return. These results point to recreating the view
as the first place to investigate. They do not isolate all the time spent
in WebKit, React, the resource bridge or the SDK.

[NativePage](../../gui/frontend/src/components/files/NativePage.tsx)
closes on unmount. The [native router](../../gui/pageview_darwin.m)
creates a new WKWebView and nonpersistent data store for a mounted plugin
page. The [tab state cache](../../gui/frontend/src/components/plugin/pageState.ts)
can restore scroll and draft values without retaining a live document.

Each provider ran four bursts at each cadence. A burst alternated Dashboard
and PR 20 times. Count an intermediate selection only if its content marker
arrived before the next input. Score the final PR separately. All 16 bursts
ended on the expected PR.

| Time between selections | Original intermediate frames | Preview intermediate frames | Original final median | Preview final median |
| --- | ---: | ---: | ---: | ---: |
| 220 ms | 76 / 76 | 76 / 76 | 39 ms | 203 ms |
| 110 ms | 76 / 76 | 0 / 76 | 29 ms | 203 ms |

The faster burst is a stress test. A missed intermediate frame does not
mean an input was lost. At that speed the user can reach the right final
tab but cannot skim intervening pages in Preview.

### Memory and cleanup

| Combined RSS | Original | Preview |
| --- | ---: | ---: |
| Launch median, 20 trials | 449.5 MiB | 516.5 MiB |
| Launch p95 | 454.9 MiB | 521.4 MiB |
| WebKit content alone at launch, median | 209.0 MiB | 276.0 MiB |
| Before rapid switching, mean of two sessions | 574.0 MiB | 618.6 MiB |
| After 80 switches per session, mean of two | 652.0 MiB | 671.1 MiB |

After the last burst and about four seconds of idle time, one shell
content process remained in Original. Preview had the shell plus one
visible plugin page. No previous plugin content process was still present
in those samples. RSS stayed above the pre-burst samples for both. This
short test does not establish long-session memory stability.

## Large queues, conversations and files

| Operation | Trials each | Original median / p95 | Preview median / p95 |
| --- | ---: | ---: | ---: |
| Return to a dashboard with 1,000 project PRs | 10 | 84.5 / 90.1 ms | 290.8 / 300.7 ms |
| Return to a PR with 700 comments | 10 | 66.8 / 69.7 ms | 240.4 / 251.0 ms |
| Open the shared diff tab for 65,536 added lines | 6 | 122.9 / 172.4 ms | 118.0 / 189.5 ms |
| Close that diff and return to the PR | 6 | 76.4 / 79.1 ms | 243.2 / 244.8 ms |

The stress runs used one session per provider for each sequence, Original
first. The small samples make p95 the maximum. Treat them as diagnostic.
Diff open measures the first mounted code container on a warmed path.
It does not wait for every line to be highlighted. The stress fixture
overrides the patch with one large text file and leaves the ordinary PR
header totals intact. Count reconciliation is outside this stress test.

### Frame intervals

| Surface | Original median / p95 | Preview median / p95 | Intervals over 33 ms, Original / Preview |
| --- | ---: | ---: | ---: |
| Queue | 17 / 18 ms | 17 / 18 ms | 0 / 0 |
| Conversation | 17 / 18 ms | 17 / 18 ms | 0 / 0 |
| Activity | 17 / 18 ms | 17 / 18 ms | 0 / 0 |
| Shared unified diff | 17 / 47 ms | 17 / 48 ms | 70 / 72 |
| Inline unified diff | — | 17 / 18 ms | — / 0 |
| Inline split diff | — | 17 / 18 ms | — / 0 |

Each cell covers four passes of 180 frame intervals, or 720 intervals.
After six warmup frames each pass advanced its scroll target by 100 CSS
pixels per animation frame. The dashboard used the original nested
project list and Preview's document list. The PR had 700 ordinary comments,
one two-reply review thread and 702 Activity entries. The virtualized
conversation and timeline in Preview reached 17,780 and 17,890 pixels at
the last sample. Other passes reached 18,000. Scripted frame
intervals cannot establish trackpad input lag, equal numbers of rows read
or whether every row was fully painted.

The [inline reader](preview-files.md) scrolls smoothly in this test, but
it displays a page of 2,000 plain-text rows at a time. The full viewer
keeps highlighting, incremental context expansion, navigation and review
controls. Both entry points eventually use that same full viewer.
The large-file stalls belong to a shared path.

## Workflow evidence

**Observed in the native comparison**

- Both restored the selected PR across launches. Both kept a review
  draft containing accented text and Japanese characters after Escape,
  switching to the dashboard and reopening the editor. Preview explicitly
  offers **Resume review**, a Markdown preview and draft discard.
- With cached rows and a disconnected dashboard, both flagged the failure
  and showed the same five counts (2, 1, 4, 37 and 22). Returning with
  authenticated data cleared the warning. The disabled fixture produced
  an explanatory state in both. Original still showed its chart area.
  Preview replaced the dashboard with the explanation.
- Both opened the shared diff and returned to the same PR. Preview also
  filtered the queue by PR number and opened the existing PR tab with
  Down and Enter.
- In the isolated home, **Create Editable Copy** produced a disabled
  development plugin. After independent consent it served the selected
  PR without the bundled draft. Renaming Activity to History in its
  TypeScript, compiling it and restarting changed only the copy. All 25
  package tests passed from the copy. Disabling it restored Original in
  the same tab. Removing the link left the tab and source directory intact.
  Reselecting the bundled provider recovered its draft.

**Earlier functional checks and differences to consider**

These modules were exercised during implementation. This comparison
did not repeat every action against both providers.

- [Dashboard](preview-dashboard.md) and [discussion](preview-detail-links.md)
  add search, grouped replies and linked checks. Preview uses bar charts,
  text identities and cards. Images show alternate text. Narrow panes
  hide some counts. Review threads open the file, with the line displayed
  as a label. External destinations outside HTTPS GitHub need confirmation.
- [Reviews](preview-reviews.md) and [lifecycle actions](preview-lifecycle.md)
  use public grants. Reviewer recents and merge method preferences are
  per PR in Preview. Original shares them across the repository. Preview
  waits for a known mergeable state, makes remote branch deletion opt-in
  and offers a link after revert. Original can navigate immediately.
- [Thread actions](preview-threads.md) retain the host's dispatch and
  confirmation UI. This can add a step. A failed Ask can lose the question
  in Preview. The original composer retains it. Preview's review editor
  also lacks the original's integrated dictation control.
- [Upgrade and consent](plugin-bundles.md), [provider recovery](plugin-view-defaults.md),
  both themes, narrow layouts, keyboard paths, changed heads, refusal,
  failure and cancellation have implementation coverage. That evidence
  includes test doubles. These benchmark trials made no live submissions,
  merges, external launches or agent dispatches.

**Still unproven**

Run the daily workflows with real GitHub latency, rate limits, provider
changes during writes, a long-lived workspace and multiple spaces before
replacement. Check keyboard-only completion, IME composition, VoiceOver,
dictation and recovery from a WebKit process crash in both views. Inserting
Unicode text does not test composition. No human usability study was run.

## Decision

**Follow-up.** The [retention experiment](preview-webview-cache.md) tests
the proposal below, including pausing subscriptions immediately and after a
short grace period. The numbers here describe the original uncached build.

Keep the opt-in comparison available. The first experiment worth approving
is to reuse a recently hidden plugin document under a strict memory limit.
It would need to suspend input and subscriptions while hidden, revalidate
grants and tab identity on resume, and discard the document on revocation,
disable, update or tab close. Re-run the same workloads and check memory
after a long session. This is a proposal only. Replacement and migration
of other app features remain separate decisions.

## How to interpret the numbers

This is a native macOS comparison with synthetic GitHub data. A production
Wails build from `d108edfa5` ran on an Apple M3 Pro with 36 GiB of RAM
and macOS 27.0.1. Both providers used the same 1851 × 1162 CSS pixel window,
2× scale, settings, restored tabs and synthetic signed-in account. The
original used its default settings. Preview 0.7 had both roles enabled in
the isolated test home. Its provider switch takes some of the available
vertical space. No daily-use installation or live GitHub data was involved.

- The test CLI supplied synthetic responses at Code Foundry's GitHub service
  boundary. The real shell, daemon, plugin bridge, SDK, tab lifecycle,
  WebKit processes and rendering ran. The synthetic service bypassed GitHub
  transport, network latency and the real upstream polling and cache policy.
  Local reads below cannot establish GitHub request volume or rate limits.
- A disposable native driver dispatched AppKit events to the app window and
  recorded dispatch times. An isolated WebKit script in each document
  observed the target DOM on an animation frame and recorded the next frame
  with that content still mounted. Targets were the PR heading and Overview
  discussion, Activity list, or dashboard rows. Refresh required a changed
  title. This measures the first opportunity to see content, with lazy
  Markdown blocks potentially still loading. The marker cannot measure
  physical screen presentation or user input latency through a trackpad.
- Launch starts immediately before executing the GUI. Each trial restarts
  both GUI and daemon and restores the same selected PR. Filesystem caches
  stay warm. Ordinary returns visit two previously opened tabs in the same
  pane after warming both. The code can show a local cached value while
  requesting a newer one. A return does not imply an in-memory plugin
  document survived the switch.
- Each provider has 20 observations per ordinary operation. Forty launches
  alternate Original, Preview, Preview, Original in repeated blocks. For
  interactive work four fresh sessions in that same order each run ten
  repetitions per operation. Medians use the middle pair. P95 is the
  nearest rank, the nineteenth ordered observation for 20 samples.
  The sample tails are descriptive and specific to this machine.
- Memory is summed resident set size from `ps` for the GUI, daemon and
  WebKit content PIDs observed by the driver. Launch samples were taken
  about 0.85 seconds after the content marker. Shared pages may be counted
  twice and separate GPU and network services are excluded. Use these
  values to estimate relative cost. The measurement
  probes and fixture overrides are absent from the shipped app.

## Inspecting the samples

The [observations](../benchmarks/preview-0.7.csv) contain ordered,
space-separated sample vectors by provider, operation and unit. No
timestamps, process IDs or PR content are included.

- `queue` and `detail` are ordinary tab returns. `refresh` is immediate and
  `refresh_delayed` includes the injected 110 ms. `restore` is the memory
  sample after launch. `document_start_ms` is measured from input dispatch
  to initialization of the page probe.
- `rapid220_1` denotes the first burst with a nominal 220 ms gap.
  Each burst has 19 inter-input gaps and 20 results. A `miss` means no
  matching content marker arrived before the next selection. The last
  value times the final PR.
- For frame statistics, concatenate the four vectors for the same
  surface, provider and mode. `inline_scroll` is split mode.
  For p95 sort the values and use one-based rank ⌈0.95 × n⌉.
- The probes, AppKit driver and service overrides were temporary build
  instrumentation. The file preserves the observations for reanalysis.
  Repeating the native runs requires recreating that instrumentation.
