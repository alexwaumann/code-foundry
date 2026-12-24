# The window's keys

The keymap that both halves are held to. `TestShellKeyTable` (keybindings_test.go) reads this table
for the commands' default chords, and `gui/frontend/src/keys/shellKeys.test.ts` for what a chord
reaches in the window.

| Key | Does |
| --- | --- |
| cmd+n | New thread |
| cmd+t | New terminal tab: linked to the focused tab's thread; from a checkout's shell of no thread (a Projects page's), another in that checkout; otherwise linked to nothing, in the home directory |
| cmd+shift+t | Reopen the most recently closed tab or pane of the space |
| cmd+j | Quick terminal of the thread: open and focus, focus when open, close when focused. From a linked surface: go to its thread and open it |
| cmd+shift+j | Ring: the thread, each of its terminal tabs, the thread. From a view it starts at the first terminal |
| cmd+shift+d | The thread's diff; again from the diff, back to the thread |
| cmd+shift+i | Thread info of the focused tab's thread (per thread) |
| cmd+p | Find a file; it opens as a tab |
| cmd+k | Palette, which opens every surface |
| cmd+w | Close the focused tab (a thread is closed from the space, never archived); focus returns to what had it before |
| cmd+shift+w | Close the focused pane |
| cmd+[ / cmd+] | Back and forward through what was focused, across panes and spaces |
| cmd+shift+[ / cmd+shift+] | Previous and next tab in the pane |
| ctrl+cmd+h j k l, ctrl+cmd+arrows | Focus the pane to the left, below, above, right; with shift, move the pane |
| ctrl+cmd+1…9 | Switch to that space |
| cmd+1…9 | Jump to that thread of the list, as today |
| cmd+shift+enter | Full screen the pane; escape leaves |
| cmd+shift+m | Collapse the focused pane to a rail, or open it again when it is collapsed |
| cmd+shift+n | The popup of the next thread that needs the user |
| cmd+r | Rename the focused tab, where it can be renamed |
| cmd+shift+r | Automatic name: a thread's is generated again, a terminal goes back to its automatic name |
| cmd+b | Sidebar |
