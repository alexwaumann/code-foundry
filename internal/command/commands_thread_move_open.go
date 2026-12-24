package command

// ViewThreadMove is the ShowView name of thread.move --pick: the move picker under a thread's
// header crumb for a thread without a project, the Run in picker for one with a project. Its
// params carry the thread's id ("thread"). Like ViewProjectAdd an action on the window, not a
// page: the window selects the thread when it does not show it, then opens the picker, whose
// Move invokes thread.move.
const ViewThreadMove = "thread.move"

// canOpenMove is when the window offers the move picker: a thread without a project or a
// workspace, the one thread.move takes. The GUI sends no project and no workspace for a
// No project thread (an archived or resident one is refused by thread.move; the GUI does
// not offer the picker for them).
func canOpenMove(c Context) bool {
	return hasThread(c) && c.ActiveProjectID == "" && c.ActiveWorkspaceID == ""
}
