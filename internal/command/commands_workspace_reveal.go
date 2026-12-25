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

// removeWorkspaceConfirm is workspace.remove's prompt for the workspace ref names: a
// synthetic workspace's instructions and skills go with it, a rooted one's root stays.
// "" (the static prompt) when the workspace cannot be read.
func removeWorkspaceConfirm(ctx context.Context, b WorkspaceBackend, ref string) string {
	w, err := findWorkspace(ctx, b, ref)
	if err != nil {
		return ""
	}
	if r := w.GetRootPath(); r != "" {
		return "Remove workspace " + w.GetName() + "? Its root folder " + r + " and everything in it stay; only the workspace and its links go."
	}
	return "Remove workspace " + w.GetName() + "? Its instructions and skills are deleted too."
}

// removeProjectConfirm is workspace.edit --remove-project's prompt: the project (by its name) and
// the workspace ref names (by its name; "" when it cannot be read: the static prompt), each with
// any character that the user would not see written out.
func removeProjectConfirm(ctx context.Context, b WorkspaceBackend, project, ref string) string {
	if ref == "" {
		return ""
	}
	w, err := findWorkspace(ctx, b, ref)
	if err != nil {
		return ""
	}
	return "Remove " + legible(project) + " from workspace " + legible(w.GetName()) + "? Nothing on disk is deleted, and its threads keep their checkouts; new threads in the workspace no longer check it out."
}
