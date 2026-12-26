package command

// A verb that one of the app's dialogs asks the user for opens that dialog for a call that left
// out what it asks (Context.OpensDialogs): the window's own controls, or a page's act from the
// user's click. The call answers at once, with nothing; what the user then does in the dialog,
// the dialog does itself, and a page sees it in its watch. Any other caller gets the error for
// what it left out, so that a script or a thread that forgot an argument never puts a dialog in
// front of the user.

// The ShowView names of those dialogs. The window that acts (the focused one, else the last
// focused) shows it, the others leave it.
const (
	// ViewWorkspaceNew is workspace.new with no projects and no root: the New Workspace dialog.
	ViewWorkspaceNew = "workspace.new"
	// ViewActionAdd is action.add without a name or a command: the action editor for a new
	// action of the "project" param's project.
	ViewActionAdd = "action.add"
	// ViewActionEdit is action.edit with only the action: the action editor for the "action"
	// param's action of the "project" param's project.
	ViewActionEdit = "action.edit"
)

// openDialog shows the dialog view, with params, for a call that may open it (OpensDialogs). ok
// false: it may not, or no window can be told, and nothing was sent.
func openDialog(windows Emitter, uctx Context, view string, params map[string]string) bool {
	if windows == nil || !uctx.OpensDialogs() {
		return false
	}
	windows.Emit(showViewIntent(view, params))
	return true
}
