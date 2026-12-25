package command

import (
	"context"
	"errors"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// CloneFunc clones a github.com repository named by ref (owner/repo or an
// https://github.com URL) into the projects directory and registers it: ProjectService.Clone
// without the stream. progress gets every output line. A malformed ref is
// InvalidArgument. The daemon wires the ProjectService handler's CloneRef.
type CloneFunc func(ctx context.Context, ref string, progress func(*v1.CloneProgress)) (*v1.Project, error)

// AddProjectHint is project.add's answer without a folder or a repository when no app window can
// show the dialog.
const AddProjectHint = "Add a project from the CLI with `code-foundry project add <folder>` " +
	"or `code-foundry project add --repo <owner/repo>`; in the app, project.add opens the Add Project dialog."

// ViewProjectAdd is the ShowView name that opens the Add Project dialog: project.add
// without a folder or a repository, from the CLI or a page in a thread, while an app window is
// open. Like ViewComposerHistory an action on the window, not a page.
const ViewProjectAdd = "project.add"

// AddProjectDialog is how project.add without a folder reaches the app windows. The zero
// value reaches none: project.add prints AddProjectHint.
type AddProjectDialog struct {
	Emitter Emitter
	// Viewed reports whether a window shows a thread now (PresenceDeps.Viewed): from a
	// thread no window shows, the dialog does not open (a model must not pop it over what
	// the user is doing). Nil: not checked.
	Viewed func(threadID string) bool
}

// open sends ViewProjectAdd to the windows when one can show it (show).
func (d AddProjectDialog) open(uctx Context) (Result, bool) {
	return d.show(uctx, ViewProjectAdd, nil)
}

// show sends the ShowView of a dialog to the windows when one can show it: some window is open
// and, from a thread's CLI, one shows that thread. ok false: nothing was sent.
func (d AddProjectDialog) show(uctx Context, view string, params map[string]string) (Result, bool) {
	if d.Emitter == nil || d.Emitter.Windows() == 0 {
		return Result{}, false
	}
	fromThread := uctx.ActiveView == "" && uctx.CallerThreadID != ""
	if fromThread && d.Viewed != nil && !d.Viewed(uctx.CallerThreadID) {
		return Result{}, false
	}
	return EmitTo(d.Emitter, showViewIntent(view, params)).CLIResult(uctx), true
}

// ProjectRegistrar registers a folder as a project (api.Project.Register).
type ProjectRegistrar interface {
	Register(context.Context, *connect.Request[v1.RegisterProjectRequest]) (*connect.Response[v1.RegisterProjectResponse], error)
}

// noRegistrar is project.add's registrar when the daemon gave none: a folder fails with
// Unimplemented.
type noRegistrar struct{}

func (noRegistrar) Register(context.Context, *connect.Request[v1.RegisterProjectRequest]) (*connect.Response[v1.RegisterProjectResponse], error) {
	return nil, connect.NewError(connect.CodeUnimplemented, errors.New("adding a folder is not configured"))
}

// RegisterProjectAdd registers project.add: the Add Project dialog, which the app presents itself,
// and the CLI or a page without a folder or a repository opens in the windows through dialog, else
// prints AddProjectHint. With a folder it registers it through projects.Register, and with a
// repository it clones it first. A nil projects makes project.add with a folder fail with
// Unimplemented; a nil clone does the same with a repository.
func RegisterProjectAdd(r *Registry, projects ProjectRegistrar, clone CloneFunc, dialog AddProjectDialog) error {
	if projects == nil {
		projects = noRegistrar{}
	}
	if clone == nil {
		clone = func(context.Context, string, func(*v1.CloneProgress)) (*v1.Project, error) {
			return nil, connect.NewError(connect.CodeUnimplemented, errors.New("clone is not configured"))
		}
	}
	return r.RegisterAll(
		Command{
			Name: "project.add",
			// pr.get: whether a project has its GitHub repository decides if a new thread clones it (work).
			Page: &PageAction{
				Changes: []string{"pr.get", "pr.list", "project.list", "worktree.list"},
				// A clone gets 15 minutes.
				Takes: 16 * time.Minute,
			},
			JSON:  projectJSON,
			Title: "Add Project",
			Description: "Add a project: start a new one, add a folder on this Mac, or clone a repository from GitHub. " +
				"With a folder it adds it; with --repo it clones a github.com repository with `gh repo clone` into " +
				"~/.code-foundry/projects/<owner>/<repo> and adds it (refused when that folder exists). With neither it " +
				"opens the Add Project dialog in the app.",
			Category: "Project",
			Args: []ArgSpec{
				{Name: "path", Type: Path, Positional: true,
					Description: "Project folder to add without the dialog (a git repository or any folder under home)"},
				{Name: "repo", Type: String, Description: "A repository to clone and add: owner/repo or https://github.com/owner/repo"},
			},
			// The GUI presents it (the dialog, which calls ProjectService.Register and Clone itself) and
			// never invokes it; this is the CLI's, a page's and a plugin's answer. The palette does not
			// prompt for an optional path.
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				path, repo := a.Path("path"), a.String("repo")
				switch {
				case path != "" && repo != "":
					return Result{}, InvalidArg("repo", "give a folder or a repository, not both")
				case repo != "":
					project, err := clone(ctx, repo, nil)
					if err != nil {
						return Result{}, err
					}
					return projectResult("cloned "+project.GetName()+" into "+project.GetPath()+" ("+project.GetId()+")", project)
				case path == "":
					if res, ok := dialog.open(uctx); ok {
						// The dialog adds the project, if the user goes on: nothing yet to print.
						res.JSON = nil
						return res, nil
					}
					return Result{Message: AddProjectHint}, nil
				}
				res, err := projects.Register(ctx, connect.NewRequest(&v1.RegisterProjectRequest{Path: path}))
				if err != nil {
					return Result{}, err
				}
				project := res.Msg.GetProject()
				return projectResult("registered "+project.GetName()+" ("+project.GetId()+")", project)
			},
		},
	)
}
