# Direct WebKit plugin documents

Interactive plugin pages and [plugin screenshots](plugin-page-shots.md)
use the same main document. A plugin has no parent frame. Files and
conversation pages still use the [file wrapper](native-html-tabs.md).
The default PR provider is unchanged.

## Boundary

- Give each plugin view a nonpersistent data store, its own package files
  and a one-use response for the main document. Limit navigation to that
  initial request. Apply the scripts-only sandbox in the response header
  so the main document has an opaque origin. Keep the existing resource
  policy, SDK imports and host-managed preferences.
- Install the [relay](../../gui/frontend/src/components/plugin/pageHost.js) in a named WKContentWorld
  at document start. Only that world has the native port. The injected
  SDK transfers a MessagePort before author code starts. The relay accepts
  one trusted transfer from the same opaque window. SDK replies never
  travel through public window messages. A separate JS world shares the
  DOM. Treat every plugin request as untrusted, including requests through
  that port. AppKit checks input and focus. The shell and daemon check the
  operation, grants, identity, revision, argument limits and cancellation.
- Keep the keyboard boundaries outside the body. WebKit traverses the
  controls between them. Enter from the end indicated by the real Tab
  event. A blocked or hidden page releases focus. Explicitly hide its
  accessibility children while the shell covers it. Setting AXHidden alone
  still exposed the remote WebKit tree behind the command palette.

## Native verification

On an M3 Pro running macOS 27.0.1, use a scratch daemon with synthetic
PRs and a production frontend. Keep the usual three hidden slots, 15 s
subscription grace and three-minute retention. Use AppKit input in the
scratch window. Observe the document from a separate measurement world.

- Inspect the macOS accessibility tree from a second process. Verify the
  PR heading and Refresh button, focused review text area, named dashboard
  search field, suppression under the command palette and return on Escape.
  Enter and leave in both directions with Tab and Shift-Tab.
- Drive the native text input client through marked に, updated にほん
  and committed 日本語. Check composition events and the final value.
  Check a Unicode review draft across Escape and a tab round trip.
- Check that a new port, fake snapshot, response or failure on the window
  cannot replace the connection. Check gesture rejection, a real refresh,
  single-use input, storage denial, blocked frames, popups and navigation.
- Terminate only the scratch plugin content process. Retry a visible
  failure and reopen a failed hidden tab. Verify fresh processes, surviving
  neighbor, restored feeds and correct PR. Wait past the data grace period
  and verify the resumed view receives the changed title.
- Check native zoom at 80%, 100% and 125% and inspect light and dark
  dashboard captures from the CLI.

These checks cover the accessibility API and native composition path on
one system. They do not cover spoken VoiceOver output, every input method
or older releases of WebKit.

## Repeat after the keyboard and channel changes

The same two-frame marker as the [prototype](../PLUGIN-ROADMAP.md#shared-sdk-and-rendering-roadmap)
requires the right content on consecutive animation callbacks. It approximates
readiness and does not measure compositor time. Twenty observations per row,
in milliseconds. Warm trials alternate the dashboard and PR 421.

| Operation | Median | p95 |
| --- | ---: | ---: |
| Restore the GUI and PR | 740 | 772 |
| Evicted PR in a fresh view | 189 | 198 |
| Warm PR | 32 | 39 |
| Warm dashboard | 34 | 39 |
| Warm PR after a click in each document | 35 | 44 |
| Warm dashboard after those clicks | 35 | 40 |

All 76 intermediate selections reached the right content before the next
input at 110 ms spacing. All four bursts ended on the intended PR.
Two additional quiet sessions with one visible PR and three hidden measured
543 and 538 MiB of summed physical footprint, 808 and 793 MiB RSS and 2.76%
and 1.99% of one CPU core. Each observation covered nine seconds with
subscriptions running. Exercising the pressure handler released all six
hidden processes, keeping both visible ones. These samples exclude shared
GPU and networking services and say little about busy background jobs.
