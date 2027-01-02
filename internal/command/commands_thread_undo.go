package command

import (
	"context"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/model"
	threadstore "github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
)

// ThreadUndoBackend is what the undo of a thread's change needs beyond its verbs: how a part
// stands now (threadstore.StandsIn, in the store), and a workspace's name for its label.
type ThreadUndoBackend interface {
	Stands(c threadstore.Change) (undo.Where, string)
	// WorkspaceName is the name of workspace ref (an id or a name); ref when it is not known.
	WorkspaceName(ref string) string
	ArchiveUndoBackend
	SnoozeUndoBackend
}

// threadUndo is the undo of thread.rename, thread.edit, thread.project.add and
// thread.project.remove: a part for each field, label and project that the call changed
// (threadstore.Changes). Each goes back with the verb that changes it, which the store does
// only while the thread still stands as the change left it. None stops a running turn: a new
// model and permissions apply at once, reasoning and the projects once Claude is idle. label
// names the change from the call's arguments.
func threadUndo(b ThreadBackend, label func(ctx context.Context, c Context, a Args) (string, error)) *Undo {
	return &Undo{
		Class: undo.Exact,
		Prepare: func(ctx context.Context, c Context, a Args) (UndoPlan, error) {
			l, err := label(ctx, c, a)
			return UndoPlan{Label: l}, err
		},
		Stands: func(_ context.Context, p undo.Part) (undo.Where, string) {
			ch, err := threadstore.ParseChange(p)
			if err != nil {
				return undo.Moved, err.Error()
			}
			return b.Stands(ch)
		},
		Back: func(_ context.Context, p undo.Part) (UndoCall, error) {
			ch, err := threadstore.ParseChange(p)
			if err != nil {
				return UndoCall{}, err
			}
			return threadWayBack(ch), nil
		},
	}
}

// threadWayBack is the call that puts ch back.
func threadWayBack(ch threadstore.Change) UndoCall {
	args := map[string]string{"thread": ch.Thread}
	switch ch.Field {
	case threadstore.FieldName:
		args["name"] = ch.Before
		return UndoCall{Command: "thread.rename", Args: args}
	case threadstore.FieldProject:
		args["project"] = ch.Key
		if ch.Before == threadstore.In {
			return UndoCall{Command: "thread.project.add", Args: args}
		}
		return UndoCall{Command: "thread.project.remove", Args: args}
	case threadstore.FieldLabel:
		if ch.Before == threadstore.In {
			args["add-label"] = ch.Key
		} else {
			args["remove-label"] = ch.Key
		}
	case threadstore.FieldWorkspace:
		args["workspace"] = ch.Before
		if ch.Before == "" {
			args["workspace"] = noWorkspace
		}
	default: // model, effort, permission and budget take their value as thread.edit does
		args[ch.Field] = ch.Before
	}
	return UndoCall{Command: "thread.edit", Args: args}
}

// undoingThread is ctx for the call of a thread's verb that puts back a part of an earlier
// change of it (UndoingIn), for its store to check (threadstore.Undoing); ctx for any other call.
func undoingThread(ctx context.Context) (context.Context, error) {
	p, ok := UndoingIn(ctx)
	if !ok {
		return ctx, nil
	}
	ch, err := threadstore.ParseChange(p)
	if err != nil {
		return ctx, err
	}
	return threadstore.Undoing(ctx, ch), nil
}

// threadNamed is the thread of a call as its toast names it: “name”, else its id.
func threadNamed(ctx context.Context, b ThreadBackend, id string) (string, error) {
	t, err := b.Get(ctx, id, false)
	if err != nil {
		return "", err
	}
	return "“" + threadNameOrID(t) + "”", nil
}

// renameUndoLabel is what thread.rename's call does, as its toast says: "Renamed “A” to “B”".
func renameUndoLabel(b ThreadBackend) func(ctx context.Context, c Context, a Args) (string, error) {
	return func(ctx context.Context, _ Context, a Args) (string, error) {
		return threadRenameLabel(ctx, b, a.String("thread"), a.String("name"), a.Bool("auto"))
	}
}

// threadRenameLabel is what renaming thread to name, or with auto by its task, does, as its toast says.
func threadRenameLabel(ctx context.Context, b ThreadBackend, thread, name string, auto bool) (string, error) {
	of, err := threadNamed(ctx, b, thread)
	if err != nil {
		return "", err
	}
	if auto {
		return "Renamed " + of + " by its task", nil
	}
	return "Renamed " + of + " to “" + strings.TrimSpace(name) + "”", nil
}

// editUndoLabel is what thread.edit's call does, as undo.list and its toast say.
func editUndoLabel(b ThreadBackend) func(ctx context.Context, c Context, a Args) (string, error) {
	return func(ctx context.Context, _ Context, a Args) (string, error) {
		of, err := threadNamed(ctx, b, a.String("thread"))
		if err != nil {
			return "", err
		}
		var given []string
		for _, f := range []string{"model", "effort", "permission", "budget", "workspace"} {
			if a.Has(f) {
				given = append(given, f)
			}
		}
		add, remove := splitList(a.String("add-label")), splitList(a.String("remove-label"))
		if len(add)+len(remove) > 0 {
			given = append(given, "labels")
		}
		if len(given) != 1 {
			return "Edited " + of, nil
		}
		switch given[0] {
		case "model":
			return "Set " + of + " to " + model.Label(a.String("model")), nil
		case "effort":
			return "Set the reasoning of " + of + " to " + a.String("effort"), nil
		case "permission":
			return "Set " + of + " to run " + a.String("permission"), nil
		case "budget":
			if usd, err := editBudget(a); err == nil && usd == 0 {
				return "Removed the budget of " + of, nil
			}
			return "Set the budget of " + of + " to $" + strings.TrimPrefix(strings.TrimSpace(a.String("budget")), "$"), nil
		case "workspace":
			if ws := a.String("workspace"); ws != noWorkspace {
				return "Made " + of + " follow workspace “" + b.WorkspaceName(ws) + "”", nil
			}
			return "Made " + of + " follow no workspace", nil
		}
		switch {
		case len(remove) == 0:
			return "Labelled " + of + " " + andList(add), nil
		case len(add) == 0:
			return "Took " + andList(remove) + " off " + of, nil
		}
		return "Changed the labels of " + of, nil
	}
}

// projectUndoLabel is what thread.project.add's or thread.project.remove's call does: "Added
// api to “login”", "Removed api from “login”".
func projectUndoLabel(r *Registry, b ThreadBackend, added bool) func(ctx context.Context, c Context, a Args) (string, error) {
	return func(ctx context.Context, _ Context, a Args) (string, error) {
		of, err := threadNamed(ctx, b, a.String("thread"))
		if err != nil {
			return "", err
		}
		name := r.projectNamer(ctx)(a.String("project"))
		if added {
			return "Added " + name + " to " + of, nil
		}
		return "Removed " + name + " from " + of, nil
	}
}
