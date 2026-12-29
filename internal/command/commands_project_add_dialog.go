package command

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// added is the answer of the Add Project dialog (AppDialog.Resolve): "project:<id>" for the
// project that the user added there, "workspace:<id>" for a workspace made from a folder of
// repositories.
func (d AddProjectDialog) added(ctx context.Context, _ map[string]string, value string) (Result, error) {
	kind, id, _ := strings.Cut(value, ":")
	switch {
	case id == "":
	case kind == "project":
		return d.addedProject(ctx, id)
	case kind == "workspace":
		return d.addedWorkspace(ctx, id)
	}
	return Result{}, InvalidArg("value", "the Add Project dialog answers with project:<id> or workspace:<id>")
}

// addedProject is the answer for the project id that the user added in the dialog.
func (d AddProjectDialog) addedProject(ctx context.Context, id string) (Result, error) {
	if d.Projects == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("projects are not configured"))
	}
	projects, err := d.Projects.List(ctx)
	if err != nil {
		return Result{}, err
	}
	for _, p := range projects {
		if p.GetId() == id {
			return addedResult("the user added "+p.GetName()+" ("+id+") in the Add Project dialog", p)
		}
	}
	return Result{}, connect.NewError(connect.CodeNotFound, fmt.Errorf("the project that the user added (%s) is gone already", id))
}

// addedWorkspace is the answer for the workspace id that the user added in the dialog, from a
// folder of repositories.
func (d AddProjectDialog) addedWorkspace(ctx context.Context, id string) (Result, error) {
	if d.Workspaces == nil {
		return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("workspaces are not configured"))
	}
	workspaces, err := d.Workspaces.List(ctx)
	if err != nil {
		return Result{}, err
	}
	for _, w := range workspaces {
		if w.GetId() == id {
			summary := publicrecord.Workspace(w)
			return Result{
				Message: "the user added the workspace " + w.GetName() + " (" + id + ") in the Add Project dialog",
				JSON:    pageapi.ProjectAdded{Workspace: &summary},
			}, nil
		}
	}
	return Result{}, connect.NewError(connect.CodeNotFound, fmt.Errorf("the workspace that the user added (%s) is gone already", id))
}
