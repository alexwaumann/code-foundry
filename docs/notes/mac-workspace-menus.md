# Workspace commands in the Mac menu bar

File owns creation, file navigation and saving, reopening and closing. View owns the
palette, sidebar, page zoom and full-screen controls. Terminal has its own menu so
starting a shell in the current folder and starting one in home sit together. Thread
holds actions on a conversation and navigation between conversations.

The Go host advertises the command names it actually installed. The main window
sends the enabled subset and the two toggle states. One report per changed state,
after the current render, with one write in flight. The window also checks the
current focus and topmost dialog when handling the click. A sheet allows the same
page actions as the key map. A prompt blocks everything except zoom. A palette can
also close itself. No command acts on a previous thread during a context change.

Wails key equivalents bind real keys. The command items leave keys to the window
so rebinding, editor shortcuts and terminal focus keep working. The keyboard guide
shows effective shortcuts. Close Window stays unbound. Window → Zoom resizes the
Mac window. View → Zoom In and Zoom Out use the same persisted scale as Settings.

For a native check, use a scratch home. Choose View → Zoom In, then File → Add
Project. File actions should dim and zoom should still work. Relaunch on the same
home and check the zoom. Reset it with the palette up. Start a terminal with no
thread, zoom once and check that the terminal still has focus. On a linked thread
check the quick terminal, Save File in an editor and the Archive and Snooze labels.
