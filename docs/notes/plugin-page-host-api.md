# Commands for packaged plugin pages

A frontend can read current application data without keeping a feed open.
The manifest grants exact command names. The first set covers thread,
project and workspace lists, PR checks, and the linked thread itself.
A linked page can also request pin, rename and archive. Existing linked
tab grants still only open the linked thread and a terminal. Pulse keeps
its original permissions. See the plugin author guide's `reference/pages.md`
for the signatures and limits.

The package's Details view and the document snapshot list the reads and
actions that apply to the surface. The shell adds the instance, version
and opaque page binding. The daemon checks the live installation, page,
scope, command and arguments again. It takes the argument types from the
registry and limits pages to fields declared in `pluginsdk.PageCommand`.
Adding a CLI flag never implicitly grants access to it.

Reads have to match a registry command marked read-only. Changes take
the existing AppKit gesture path. Both reach the same command invocation
and confirmation code as executables, with the installation as caller.
[Interactive page actions](plugin-page-actions.md) now wait for the
answer in the initiating window. Headless calls still set `asked` when
handing a confirmation to the app.
A mutation does not return the underlying thread JSON. Getting that
record takes its own grant. Calls are cancelled on unmount. Never replay
a mutation automatically, even on timeout.

For the macOS check, use a scratch plugin with global and thread pages.
List threads on mount. Open the linked view and read the thread. A pin
request at startup must fail. Rename and pin from button clicks, then
read the thread again and compare with the sidebar and CLI. Check Details
in each view. Switch tabs during an outstanding call and ensure the next
document gets no old reply.
