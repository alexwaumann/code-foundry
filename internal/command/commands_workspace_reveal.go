package command

import (
	"context"
	"fmt"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// findWorkspace is the workspace ref names: its id, or its name in any case.
func findWorkspace(ctx context.Context, b WorkspaceLister, ref string) (*v1.Workspace, error) {
	res, err := b.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, w := range res {
		if w.GetId() == ref || strings.EqualFold(w.GetName(), ref) {
			return w, nil
		}
	}
	return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("workspace %s not found (code-foundry workspace list)", ref))
}

// workspaceFolder is where a thread whose primary is the workspace runs: the root of a
// rooted workspace, else its managed dir.
func workspaceFolder(w *v1.Workspace) string {
	if r := w.GetRootPath(); r != "" {
		return r
	}
	return w.GetManagedDir()
}

// removeWorkspaceConfirm is workspace.remove's question and the text under it for the workspace
// ref names: a synthetic workspace's instructions and skills go with it, a rooted one's root
// stays. "" (the static question) when the workspace cannot be read.
func removeWorkspaceConfirm(ctx context.Context, b WorkspaceBackend, ref string) (question, detail string) {
	w, err := findWorkspace(ctx, b, ref)
	if err != nil {
		return "", ""
	}
	question = "Remove the workspace “" + legible(w.GetName()) + "”?"
	if r := w.GetRootPath(); r != "" {
		return question, "Its root folder " + legible(tildePath(r)) + " stays with everything in it. The projects stay."
	}
	return question, "Its instructions and skills are deleted. This cannot be undone. The projects stay."
}

// removeProjectConfirm is workspace.edit --remove-project's prompt: the projects (by their names)
// and the workspace ref names (by its name; "" when it cannot be read: the static prompt), each
// with any character that the user would not see written out.
func removeProjectConfirm(ctx context.Context, b WorkspaceBackend, projects []string, ref string) string {
	if ref == "" || len(projects) == 0 {
		return ""
	}
	w, err := findWorkspace(ctx, b, ref)
	if err != nil {
		return ""
	}
	them := "its threads keep their checkouts; new threads in the workspace no longer check it out."
	if len(projects) > 1 {
		them = "their threads keep their checkouts; new threads in the workspace no longer check them out."
	}
	return "Remove " + andList(legibles(projects)) + " from workspace " + legible(w.GetName()) + "? Nothing on disk is deleted, and " + them
}
