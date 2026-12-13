# Keep an HTML artifact active while its tab is open

A live dashboard can keep receiving updates after the user switches tabs.
A [verified HTML artifact](artifact-requests.md) requests `background.active`
together with its data groups. For example, adapt the
[thread count example](artifact-events.md) by changing the request.

```js
const result = await view.permissions.request(["threads.read", "background.active"])
```

When the permission is denied, keep using the dashboard in the foreground.
The saved answer belongs to the artifact. Each loaded copy that wants to
stay active should request the group on startup. Only unanswered groups
cause a prompt. The user can edit the answer in **Permissions**.

## While hidden

| State | Existing subscriptions | New subscriptions and reads |
| --- | --- | --- |
| Ordinary warm tab | Continue for 15 seconds | Defer subscriptions. Decline reads. |
| Approved, waiting for a slot | Pause immediately | Defer subscriptions. Decline reads. |
| Approved, active | Continue | Allow with the appropriate data grant. |

- Only a ready artifact in a full tab joins the cache. Opening a saved
  layout does not start unseen tabs. Expanded thread pages close with
  their viewer. Inline cards and ordinary HTML previews stay outside
  this system.
- The [same budget](active-plugin-tabs.md) covers plugins and artifacts
  across all panes and spaces. **Settings → Plugins → Keep active while
  open** shows the active and waiting counts and sets the shared limit
  from zero to five, with three by default. The limit is available even
  when no plugin has requested background access.
- Active tabs keep their slots. A waiting tab still in memory can resume
  when a slot opens. Three additional warm slots last up to three minutes.
  Ordinary tabs can be released earlier when their pane leaves the layout.
  Closing the tab, replacing the document or memory pressure releases the
  hidden view. Native views retained for artifacts never enter a plugin's
  reusable view pool.
- A hidden page cannot use a gesture, run actions, navigate, open a dialog
  or request permissions. Switching away dismisses pending questions.
  Revoking background access or losing a slot immediately pauses feeds
  and cancels pending reads. Data permissions are independent and the
  daemon checks the verified edition and grant on each delivery.
- On resume, expect current snapshots. Discard stale state when replacing
  a snapshot. Missed events and cancelled calls are never replayed.
  WebKit may throttle timers. Pausing feeds does not terminate JavaScript.
  Use a plugin backend for independent work that must outlive a tab.

## Native checks

In a scratch Mac client an artifact subscribed to settings events and read
a thread list on each update. It received changes 26 seconds after hiding,
paused at a zero limit and resumed in the same document with a fresh
snapshot. Removing the grant stopped delivery immediately. Without the
grant, existing feeds delivered early changes, new reads were declined,
and a change after 21 seconds was absent until a new snapshot on return.

At a limit of one, a plugin waited behind the artifact. Revoking the
artifact's access let the plugin run. Reapproval queued the artifact,
which resumed when the plugin was paused. Simulated memory pressure
released the hidden document. Reopening used the saved permissions.
