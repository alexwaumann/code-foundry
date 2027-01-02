package command

import (
	"context"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// projectFieldUndo is the undo of project.rename and project.edit: one part, the field before and
// after (project.Change), put back with the same verb, which the store does only while the
// project still stands as the call left it. label names the change from the project as it is
// before the call.
func projectFieldUndo(b ProjectBackend, label func(p *v1.Project, a Args) string) *Undo {
	return &Undo{
		Class: undo.Exact,
		Prepare: func(ctx context.Context, _ Context, a Args) (UndoPlan, error) {
			p, err := listedProject(ctx, b, a.String("project"))
			if err != nil {
				return UndoPlan{}, err
			}
			return UndoPlan{Label: label(p, a)}, nil
		},
		Stands: func(ctx context.Context, part undo.Part) (undo.Where, string) {
			c, err := project.ParseChange(part)
			if err != nil {
				return undo.Moved, err.Error()
			}
			p, err := listedProject(ctx, b, c.Project)
			if err != nil {
				return undo.Gone, "the project was removed since"
			}
			return c.Stands(c.Now(p.GetName(), p.GetIncludeIgnored()), true)
		},
		Back: func(_ context.Context, part undo.Part) (UndoCall, error) {
			c, err := project.ParseChange(part)
			if err != nil {
				return UndoCall{}, err
			}
			if c.Field == project.FieldName {
				return UndoCall{Command: "project.rename", Args: map[string]string{"project": c.Project, "name": strings.Join(c.Before, "")}}, nil
			}
			return UndoCall{Command: "project.edit", Args: map[string]string{"project": c.Project, "include-ignored": strings.Join(c.Before, ",")}}, nil
		},
	}
}

// listedProject is the registered project id, as the backend lists it.
func listedProject(ctx context.Context, b ProjectBackend, id string) (*v1.Project, error) {
	list, err := b.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, p := range list {
		if p.GetId() == id {
			return p, nil
		}
	}
	return nil, pageapi.Errorf(pageapi.NotFound, "no project %q", id)
}

// undoingProject is ctx for a call of project.rename or project.edit that puts back a part of an
// earlier one (undo.run), which its store then does only while the project still stands as that
// call left it; ctx as it is for any other call.
func undoingProject(ctx context.Context) (context.Context, error) {
	p, ok := UndoingIn(ctx)
	if !ok {
		return ctx, nil
	}
	c, err := project.ParseChange(p)
	if err != nil {
		return nil, err
	}
	return project.Undoing(ctx, c), nil
}
