# Terminal tabs for plugin tasks

Pulse has a thread view with an **Open terminal** button. Clicking it twice
should return to the same shell, including after the user moves the tab or
restarts Pulse. The host owns the native terminal and its keyboard focus.
A plugin page can scroll, hide or reload independently.

## Identity and lifetime

The plugin manager derives a link by hashing the install origin, canonical
surface instance (including plugin, surface and scope) and stable task key.
The same key on a standalone board and on each thread produces separate
links. A package from a different origin cannot take a link by reusing the
plugin name.

The layout stores the link and display label on the terminal tab. The tab's
identity stays the terminal ID. Moving a tab or resetting a shell keeps its
task. Undoing a close creates a fresh shell and drops the old link, since
the task may already have another shell. Lookup includes terminals put away
with a thread. A second lookup inside the layout operation protects against
a user detaching the tab while a request is in flight.

Open serializes lookup and creation. Wide panes split right, tall narrow
ones split below, and small ones use normal surface placement. Focus follows
the user's tab, then sends the existing terminal focus intent to xterm. The
host removes a new shell if its tab could not be placed.

The **Detach** control and tab menu remove only the plugin link. The user
keeps the terminal, its thread association and its **Closes with thread**
choice. Ending the plugin has no effect on these ordinary user shells.

## Access

The four exact operations in the plugin author reference are independent
grants. Frontend calls use the live page binding, version and gesture checks.
Go calls use the open surface on the current connection. Both supply just
a task key. The host selects a login shell and the thread checkout or the
user's home. No operation accepts a terminal ID, input, directory or command.
The existing plugin-owned terminal API handles running tools separately.

## Verification

- Race tests cover simultaneous opens, moving a tab, reopening hidden tabs,
  retaining and detaching, separate tasks and placement at three sizes.
- The executable fixture checks the live instance and exact grants through
  the SDK transport. Page tests exercise both scopes and reject stale calls
  and extra arguments. Undoing a terminal close drops its task link.
- In the scratch Wails app, open Pulse on a thread, click **Open terminal**,
  restart Pulse and click again. Verify the terminal ID stays the same and
  the keyboard returns to xterm. Turn off **Closes with thread**, detach
  and open again. Both shells should be running.
