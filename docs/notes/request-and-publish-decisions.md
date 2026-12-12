# Request drafts and project publishing

## Returning to a request

The [request panel](request-panel.md) already ignores repeated decision keys and keeps
digits in the editor. WebKit exercises a held 1 across the move to a second permission,
then a fresh press. Arrow keys can still repeat outside a text field.

Each pending request has at most one editable field on its current page. Its in-memory
draft now records whether the user was editing that field. The field becomes the
request's Tab stop, so the popup, request steps and Shift+Tab from the composer all
return to the same place. Escape leaves the field and preserves its text. A failed
response leaves the draft available for retry. The daemon's pending list retires it
on resolution. No extra thread watch or disk storage is needed.

Opening a popup from a request line can remove its hover card before the parent row
gets a pointer leave. Clearing that hover prevents the row's card from covering the
draft when the user chooses Go to thread.

## Closing after a failed publish

Add Project owns the newly created project across all three tabs. Escape, Close and
the backdrop ask whether to keep it. Keep local selects the project just as the New
tab does. Going back or dismissing either question leaves the folder and dialog
intact. Only Delete folder… followed by confirmation of the full path sends the
confirmed `project.delete`. Without a path the dialog offers no deletion.

The first choice focuses Keep local. The second focuses Cancel so holding Enter
cannot approve deletion. In WebKit the underlying dialog can trap React's initial
focus, so the choice reapplies its keyboard default when Radix hands it focus.

For an existing project, all close paths check the Publish dialog's busy flag.
Each opening has its own sequence number. Late results cannot dismiss or unlock
a newer opening, show an old error there or toast an old success. The daemon
continues any publish already requested.

Vitest covers retries, resolution, stale replies and the folder choices. The
isolated WebKit mock uses the refused repository name `taken` and the three
requests on `s-ny-multi`. No daemon change or migration is required.
