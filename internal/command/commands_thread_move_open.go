package command

// ViewThreadMove is the ShowView of thread.move with ask: the move picker under the thread's
// header crumb for a thread without a project, Run In for one with somewhere else to run. Its
// params carry the thread's id ("thread") and the project the call gives ("project"), which the
// picker filters on. Like ViewProjectAdd an action on the window, not a page: the window selects
// the thread when it does not show it, then opens the picker, whose Move invokes thread.move.
const ViewThreadMove = "thread.move"
