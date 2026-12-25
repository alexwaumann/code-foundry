/**
 * The calls of the daemon's rows (Command.rows) that the window names itself: a presenter, a gate
 * or a menu item keyed by one (callOf). A row's call is the command's name and the arguments it
 * gives, as the daemon writes it; rowCalls.test.ts holds each to the generated list, so that a
 * row renamed in Go cannot leave its key or menu item behind without a failing test.
 */

/** Previous Thread: the thread above in the sidebar. */
export const NEXT_BACK = "thread.next --back";
/** Next Thread Needing You (cmd+shift+n): the next Needs you popup. */
export const NEXT_WAITING = "thread.next waiting";
/** Next Finished Thread (cmd+shift+b): the unread thread that changed last. */
export const NEXT_DONE = "thread.next done";
/** Search Threads (cmd+shift+f): the Find dialog over every thread. */
export const SEARCH_TEXT = "thread.goto --text";
/** Snooze to Default (cmd+shift+s). */
export const SNOOZE_DEFAULT = "thread.snooze --snoozed";
/** Unsnooze Thread. */
export const UNSNOOZE = "thread.snooze --snoozed=false";
/** Stop Waiting: everything that would wake the thread, and its background shells. */
export const STOP_WAITING = "thread.unsubscribe --all --shells";
/** Move Thread to a Project or Workspace…, or Run Thread In… for a thread with a project. */
export const MOVE_PICK = "thread.move --pick";
/** New thread on this branch: like the active thread. */
export const NEW_LIKE = "thread.new --like active";
/** Regenerate Thread Name. */
export const RENAME_AUTO = "thread.rename --auto";
/** Ask the Model for a Theme…: the Themes page's Ask the model gives composer.open the same text (themeCards' ASK_THEME_TEXT). */
export const ASK_THEME = "composer.open --no-project --text 'Make a color theme for Code Foundry and apply it: '";
