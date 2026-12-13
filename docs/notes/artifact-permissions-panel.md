# Reviewing saved permissions in the app

Open **Permissions** in the footer of a verified HTML tab or the controls
of an expanded thread page. The panel shows the file name and the full
path on hover. Each saved group has a description, its current decision
and a switch. Turning a switch off saves Deny. No group appears until it
has a recorded decision. Inline conversation cards stay as they are.

The control lives in Code Foundry. An HTML file gains no new bridge calls.
[Saved artifact decisions](artifact-permissions.md) are separate from
existing access through a thread or the page bridge. Where the bridge
is available the panel explains that distinction. [SDK artifacts](artifact-requests.md)
can ask for groups and observe saved answers through their private channel.
Authorization of calls and shutdown of revoked feeds are follow-up work.

## Updates and replacement

Opening the panel reads the daemon's current decisions. Verify the whole
reply against the canonical path, artifact ID and [document ID](artifact-document.md)
when available. A new edition closes the panel. Send a single change
with the revision the user saw. While saving or refreshing, leave keyboard
focus in place and block additional changes. On conflict, show the current
review and let the user decide again. Never replay a click automatically.

Every open copy follows page events and reconnects. The panel also shares
the view's file watch, since an identical replacement can change identity
without changing the text. Watch the path as opened and refresh access
for the canonical path. Losing the verified identity closes the panel.
File stamps can miss a substitution with the same size and modification
time. The daemon still verifies the file on every review and edit.

## Native checks

Use a verified scratch page with a mix of saved decisions. Open it as a
file tab and expand it in the conversation. Click controls over the native
WebKit view, check the CLI result, change another decision from the CLI
and see the open panel update. Escape returns focus to the trigger without
closing the page. Replace the file with an identical copy and then restore
the original file. Only the original gets its decisions back.
