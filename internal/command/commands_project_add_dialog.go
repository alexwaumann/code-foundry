package command

import (
	"context"
	"errors"
	"fmt"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/windowdialog"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A page's project.add without a folder or a repository waits for the user in the Add Project
// dialog, as file.write --save-as waits in the save dialog: the daemon names the window in front
// (internal/windowdialog), that window shows the dialog, and answers with project.added once the
// user added a project or a workspace there, or closed it. What the dialog adds, it adds itself.

// AddedProject is what the user added in the Add Project dialog, by id: a project, or a workspace
// made from a folder of repositories. Neither: they closed it (windowdialog.Answer's Cancelled).
type AddedProject struct {
	Project, Workspace string
}

// ProjectDialogs show the Add Project dialog in the window in front for a page's project.add
// (windowdialog.Dialogs), and answer with what the user added there.
type ProjectDialogs interface {
	Ask(ctx context.Context, show func(id, window string)) (windowdialog.Answer[AddedProject], error)
	Answered(id, window string, ans windowdialog.Answer[AddedProject]) error
}

// AddProjectDialogWords are the Add Project dialog's errors (windowdialog.Words).
var AddProjectDialogWords = windowdialog.Words{
	NoWindow: "no app window is open to show the Add Project dialog",
	Busy:     "the window in front shows the Add Project dialog for a page already",
	Gone:     "the window closed before anything was added in the Add Project dialog",
	Timeout:  "nothing was added in the Add Project dialog in time",
	NotAsked: "no Add Project dialog waits for that answer",
}

// add is project.add without a folder or a repository, on tab ("" for the first). A page's act
// from a click waits for the dialog. A page or a plugin otherwise is refused: no dialog comes
// over what the user does unless they clicked for it. The CLI and a thread open it as they always
// have, and do not wait: AddProjectHint when no window can show it.
func (d AddProjectDialog) add(ctx context.Context, uctx Context, tab string) (Result, error) {
	switch {
	case uctx.OpensDialogs() && !uctx.FromWindow():
		return d.wait(ctx, tab)
	case !uctx.Agent && (uctx.Origin == OriginPage || uctx.Origin == OriginPlugin):
		return Result{}, Failed(pageapi.Errorf(pageapi.Gesture,
			"project.add without a folder or a repository opens the Add Project dialog, which a page does only from the user's click or key press: start it in the handler, before slow awaits"))
	}
	if res, ok := d.open(uctx, tab); ok {
		// The dialog adds the project, if the user goes on: nothing yet to print.
		res.JSON = nil
		return res, nil
	}
	return Result{Message: AddProjectHint}, nil
}

// wait has the window in front show the Add Project dialog, on tab, and answers with what the
// user added there. Cancelling the call ends the wait, not the dialog nor what it does.
func (d AddProjectDialog) wait(ctx context.Context, tab string) (Result, error) {
	if d.Waits == nil || d.Emitter == nil {
		return Result{}, notShown(fmt.Errorf("%w: nothing was added", AddProjectDialogWords.Err(windowdialog.ErrNoWindow)))
	}
	params := map[string]string{}
	if tab != "" {
		params["tab"] = tab
	}
	ans, err := d.Waits.Ask(ctx, func(id, window string) {
		params["id"], params["window"] = id, window
		d.Emitter.Emit(showViewIntent(ViewProjectAdd, params))
	})
	switch {
	case errors.Is(err, windowdialog.ErrNoWindow):
		return Result{}, notShown(fmt.Errorf("%w: open the app (app.open), or add a folder or a repository that you name", err))
	case errors.Is(err, windowdialog.ErrGone):
		return Result{}, notShown(fmt.Errorf("%w: nothing was added", err))
	case errors.Is(err, windowdialog.ErrBusy):
		return Result{}, Failed(&pageapi.Error{Code: pageapi.TooMany, Err: fmt.Errorf("%w, which the user answers first", err)})
	case errors.Is(err, windowdialog.ErrTimeout):
		// A clone started there may take longer still: what it adds reaches project.list.
		return Result{}, Failed(&pageapi.Error{Code: pageapi.Running, Err: fmt.Errorf(
			"%w (%v): the dialog goes on, and project.list shows the project once the user adds it", err, pageapi.UserWait)})
	case err != nil:
		return Result{}, err
	case ans.Cancelled:
		return Result{Message: "the user closed the Add Project dialog without adding anything", JSON: pageapi.ProjectAdded{Cancelled: true}}, nil
	case ans.Value.Workspace != "":
		return d.addedWorkspace(ctx, ans.Value.Workspace)
	case ans.Value.Project != "":
		return d.addedProject(ctx, ans.Value.Project)
	}
	return Result{}, Failed(errors.New("the app's window could not show the Add Project dialog, so nothing was added"))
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

// added is project.added: the window's answer to the Add Project dialog that it showed for a
// page's project.add.
func (d AddProjectDialog) added() Command {
	return Command{
		Internal:     ForWindow,
		Name:         "project.added",
		NoIndex:      true,
		NoPalette:    true,
		NoKeybinding: true,
		Title:        "Answer the Add Project Dialog",
		Description:  "The window's answer to the Add Project dialog that a page's project.add had it show: the project or the workspace that the user added, or that they closed it.",
		Category:     "Project",
		Args: []ArgSpec{
			{Name: "dialog", Type: String, Required: true, Description: "The dialog's id, the ShowView's id"},
			{Name: "window", Type: String, Required: true, Description: "The window that answers: its events stream's client id"},
			{Name: "answer", Type: Enum, Enum: []string{"project", "workspace", "cancelled"}, Required: true, Description: "What became of the dialog"},
			{Name: "id", Type: String, Description: "With project or workspace: the id of the one that the user added"},
		},
		Run: func(_ context.Context, _ Context, a Args) (Result, error) {
			var ans windowdialog.Answer[AddedProject]
			id := a.String("id")
			switch a.String("answer") {
			case "project":
				ans.Value.Project = id
			case "workspace":
				ans.Value.Workspace = id
			default:
				ans.Cancelled = true
			}
			if !ans.Cancelled && id == "" {
				return Result{}, InvalidArg("id", "a project or a workspace needs the id of the one that the user added")
			}
			if d.Waits == nil {
				return Result{}, connect.NewError(connect.CodeFailedPrecondition, AddProjectDialogWords.Err(windowdialog.ErrNotAsked))
			}
			if err := d.Waits.Answered(a.String("dialog"), a.String("window"), ans); err != nil {
				return Result{}, connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf("%w: the page stopped waiting, and project.list has what was added", err))
			}
			return Result{}, nil
		},
	}
}
