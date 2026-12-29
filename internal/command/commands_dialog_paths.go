package command

// The ShowView names of the dialogs that ask opens (dialog.go), besides project.add's and
// project.publish's. The window that acts (the focused one, else the last focused) shows one
// without an id, the one named by "window" one with an id.
const (
	// ViewWorkspaceNew is workspace.new's: the New Workspace dialog, with the "name" and
	// "projects" params that the call gives.
	ViewWorkspaceNew = "workspace.new"
	// ViewActionAdd is action.add's: the action editor for a new action of the "project"
	// param's project.
	ViewActionAdd = "action.add"
	// ViewActionEdit is action.edit's: the action editor for the "action" param's action of the
	// "project" param's project.
	ViewActionEdit = "action.edit"
)
