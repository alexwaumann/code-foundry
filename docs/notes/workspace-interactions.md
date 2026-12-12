# Tab focus, menus and space drops

The top bar reserves the history controls’ width before the first command list
arrives. Otherwise they can move a space tab by 58 px between aiming and releasing.

All three tab strips move keyboard focus along their visual axis. Arrow keys wrap.
Home and End reveal the first or last tab. The scroller moves only enough to show the
focused tab. Enter and Space still use the tab's usual action. A rename field can
keep selecting text without changing tabs.

Dropdown menus, their submenus, context menus and selects appear at their final
size. Their opacity changes over 100 ms on open and 70 ms on close. Different
animation names let Radix cancel an exit when the menu reopens. Reduce Motion
skips the fades. Keep the existing focus handoff on the closing menu's items.

A space tab stays outlined between release and the layout commit. The destination's
miniature panes fill once, then fade over 260 ms. With Reduce Motion the fill stays
still for 350 ms. A drop onto a space leaves the original space and keyboard alone.
The cue is independent of the drag ghost, which ends on release. Another drag,
Escape or a change of space dismisses feedback. The move may already be committed.

A group uses the same command and selection handling as the bulk menu. Failed
rows stay selected for retry. Check every member in the destination
after the expected revision. A timeout, partial result or refusal must never look
like a successful drop. Moves inside the grid retain their own focus behavior.
