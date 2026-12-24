package command

// ViewFinishedNext is the ShowView name that opens the unread thread whose status changed
// last, in any space: an unseen finished turn or a call that does not block (a woken snooze,
// a notification), never a blocked ask (Needs you's). Its space is shown and its tab focused
// or opened, as a sidebar row's click does; nothing when no thread is unread. An action on
// per-window GUI state like ViewNeedsNext.
const ViewFinishedNext = "finished.next"
