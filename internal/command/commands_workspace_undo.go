package command

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// workspaceUndo is the undo of workspace.edit and workspace.rename: a part for each member taken
// out or added, and for the default, the name and the root that changed (workspace.Changes). Each
// is put back with workspace.edit, which its store does only while the workspace still stands as
// the edit left it. label names the change from the call's arguments.
func workspaceUndo(b WorkspaceBackend, label func(ctx context.Context, c Context, a Args) (string, error), asked bool) *Undo {
	return &Undo{
		Class:            undo.Exact,
		AskedUnlessToast: asked,
		Prepare: func(ctx context.Context, c Context, a Args) (UndoPlan, error) {
			l, err := label(ctx, c, a)
			return UndoPlan{Label: l}, err
		},
		Stands: func(_ context.Context, p undo.Part) (undo.Where, string) {
			ch, err := workspace.ParseChange(p)
			if err != nil {
				return undo.Moved, err.Error()
			}
			return b.Stands(ch)
		},
		Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
			ch, err := workspace.ParseChange(p)
			if err != nil {
				return UndoCall{}, err
			}
			args := map[string]string{"workspace": ch.Workspace}
			switch ch.Field {
			case workspace.FieldMember:
				if ch.Before == workspace.In {
					args["add-project"] = ch.Project
				} else {
					args["remove-project"] = ch.Project
				}
			case workspace.FieldPrimary:
				args["primary"] = ch.Before
			case workspace.FieldName:
				args["name"] = ch.Before
			case workspace.FieldRoot:
				args["root"] = ch.Before
			}
			return UndoCall{Command: "workspace.edit", Args: args}, nil
		},
	}
}

// editLabel is what workspace.edit's call does, as its toast says: "Removed beta from “login”".
func editLabel(r *Registry, b WorkspaceBackend, ws func(Context, Args) (string, error)) func(ctx context.Context, c Context, a Args) (string, error) {
	return func(ctx context.Context, c Context, a Args) (string, error) {
		ref, err := ws(c, a)
		if err != nil {
			return "", err
		}
		w, err := findWorkspace(ctx, b, ref)
		if err != nil {
			return "", err
		}
		name := r.projectNamer(ctx)
		of := "“" + w.GetName() + "”"
		removed, added := mapNames(splitList(a.String("remove-project")), name), mapNames(splitList(a.String("add-project")), name)
		renamed, primary, root := strings.TrimSpace(a.String("name")) != "", a.String("primary") != "", a.Path("root") != ""
		switch {
		case len(added) == 0 && !renamed && !primary && !root && len(removed) > 0:
			return "Removed " + andList(removed) + " from " + of, nil
		case len(removed) == 0 && !renamed && !primary && !root && len(added) > 0:
			return "Added " + andList(added) + " to " + of, nil
		case len(removed) == 0 && len(added) == 0 && !primary && !root && renamed:
			return "Renamed " + of + " to “" + strings.TrimSpace(a.String("name")) + "”", nil
		case len(removed) == 0 && len(added) == 0 && !renamed && !root && primary:
			return "Changed where new threads start in " + of, nil
		}
		return "Edited " + of, nil
	}
}

// renameLabel is what workspace.rename's call does.
func renameLabel(b WorkspaceBackend, ws func(Context, Args) (string, error)) func(ctx context.Context, c Context, a Args) (string, error) {
	return func(ctx context.Context, c Context, a Args) (string, error) {
		ref, err := ws(c, a)
		if err != nil {
			return "", err
		}
		w, err := findWorkspace(ctx, b, ref)
		if err != nil {
			return "", err
		}
		return "Renamed “" + w.GetName() + "” to “" + strings.TrimSpace(a.String("name")) + "”", nil
	}
}

// undoingChange is the part of an earlier edit that ctx's call of workspace.edit puts back, nil
// for any other call.
func undoingChange(ctx context.Context) (*workspace.Change, error) {
	p, ok := UndoingIn(ctx)
	if !ok {
		return nil, nil
	}
	ch, err := workspace.ParseChange(p)
	if err != nil {
		return nil, err
	}
	return &ch, nil
}

// workspaceRemoveUndo is workspace.remove's undo: one part, the workspace as it was and where its
// folder is held until the undo ends (workspace.Gone, which the store records before anything
// goes), put back by workspace.restore, which only an undo runs. It puts everything back, so the
// remove's question goes where the toast shows it. Its end moves the held folder on to the Trash.
func workspaceRemoveUndo(b WorkspaceBackend, ws func(Context, Args) (string, error)) *Undo {
	return &Undo{
		Class:            undo.Exact,
		AskedUnlessToast: true,
		Prepare: func(ctx context.Context, c Context, a Args) (UndoPlan, error) {
			ref, err := ws(c, a)
			if err != nil {
				return UndoPlan{}, err
			}
			w, err := findWorkspace(ctx, b, ref)
			if err != nil {
				return UndoPlan{}, err
			}
			return UndoPlan{Label: "Removed workspace “" + w.GetName() + "”"}, nil
		},
		Stands: func(_ context.Context, p undo.Part) (undo.Where, string) {
			g, err := workspace.ParseGone(p)
			if err != nil {
				return undo.Moved, err.Error()
			}
			return b.GoneStands(g)
		},
		Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
			g, err := workspace.ParseGone(p)
			if err != nil {
				return UndoCall{}, err
			}
			return UndoCall{Command: "workspace.restore", Args: map[string]string{"workspace": g.ID}}, nil
		},
		Finish: func(_ context.Context, p undo.Part) {
			if g, err := workspace.ParseGone(p); err == nil {
				b.FinishGone(g)
			}
		},
	}
}

// workspaceRestoreCommand is workspace.restore: workspace.remove's way back, which only undo.run
// runs (ForUndo), with the workspace as the remove recorded it (UndoingIn). Arguments of anybody's
// own could make any workspace again, with any members.
func workspaceRestoreCommand(b WorkspaceBackend) Command {
	return Command{
		Name:     "workspace.restore",
		Internal: ForUndo, NoPalette: true, NoKeybinding: true, NoIndex: true,
		JSON:  workspaceJSON,
		Title: "Restore Workspace",
		Description: "Put back a workspace that workspace.remove forgot, as its undo recorded it: its name, root, projects and " +
			"default, and its folder from where the app kept it. Nothing changes where a workspace of its name was made since, or its folder is gone from there.",
		Category: "Workspace",
		Args: []ArgSpec{
			{Name: "workspace", Type: String, Required: true, Positional: true, Description: "The id of the workspace that was removed"},
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			p, ok := UndoingIn(ctx)
			if !ok {
				return Result{}, errors.New("workspace.restore runs only as an undo's way back")
			}
			g, err := workspace.ParseGone(p)
			if err != nil {
				return Result{}, err
			}
			if g.ID != a.String("workspace") {
				return Result{}, fmt.Errorf("the undo recorded workspace %s, not %s", g.ID, a.String("workspace"))
			}
			w, err := b.Restore(ctx, g)
			if err != nil {
				return Result{}, err
			}
			return workspaceResult("restored workspace "+w.GetName(), w)
		},
	}
}
