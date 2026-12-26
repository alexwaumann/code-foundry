package command

import (
	"context"
	"errors"
	"reflect"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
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
// without a folder or a repository, from the CLI or a page's click, while an app window is
// open. Like ViewComposerHistory an action on the window, not a page. Its "tab" param is the
// dialog's tab that the caller named (AddProjectTabs), none for the first. For a page's click it
// has an "id" and a "window" too: only that window shows it, and answers with project.added.
const ViewProjectAdd = "project.add"

// AddProjectTabs are the values of project.add --from, and the Add Project dialog's tabs that
// they open.
var AddProjectTabs = map[string]string{"folder": "local", "github": "github", "new": "new"}

// AddProjectDialog is how project.add without a folder reaches the app windows. The zero
// value reaches none: project.add prints AddProjectHint.
type AddProjectDialog struct {
	Emitter Emitter
	// Viewed reports whether a window shows a thread now (PresenceDeps.Viewed): from a
	// thread no window shows, the dialog does not open (a model must not pop it over what
	// the user is doing). Nil: not checked.
	Viewed func(threadID string) bool
	// Waits is the dialogs that a page's click waits for (project.added answers them), and
	// Projects and Workspaces read what the user added there. Nil Waits: a page's click is told
	// that no window can show it.
	Waits      ProjectDialogs
	Projects   ProjectLister
	Workspaces WorkspaceLister
}

// open sends ViewProjectAdd to the windows when one can show it (show), on tab ("" for the first).
func (d AddProjectDialog) open(uctx Context, tab string) (Result, bool) {
	var params map[string]string
	if tab != "" {
		params = map[string]string{"tab": tab}
	}
	return d.show(uctx, ViewProjectAdd, params)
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
			JSON:  reflect.TypeFor[pageapi.ProjectAdded](),
			Title: "Add Project",
			Description: "Add a project: start a new one, add a folder on this Mac, or clone a repository from GitHub. " +
				"With a folder it adds it; with --repo it clones a github.com repository with `gh repo clone` into " +
				"~/.code-foundry/projects/<owner>/<repo> and adds it (refused when that folder exists). With neither it " +
				"opens the Add Project dialog in the app, on the tab that --from names. A page's call from a click then " +
				"waits until the user adds something there or closes it, and answers with what was added, or cancelled. " +
				"A clone that the user starts there may outlast the call: the call then ends as running, the dialog goes " +
				"on, and project.list shows the project once it is added. A page's call without a click is refused.",
			Category: "Project",
			Args: []ArgSpec{
				{Name: "path", Type: Path, Positional: true,
					Description: "Project folder to add without the dialog (a git repository or any folder under home)"},
				{Name: "repo", Type: String, Description: "A repository to clone and add: owner/repo or https://github.com/owner/repo"},
				{Name: "from", Type: Enum, Enum: []string{"folder", "github", "new"},
					Description: "Without a folder or a repository: the Add Project dialog's tab to open on, a folder on this Mac, a repository on GitHub, or a new project"},
			},
			// The GUI presents it (the dialog, which calls ProjectService.Register and Clone itself) and
			// never invokes it; this is the CLI's, a page's and a plugin's answer. The palette does not
			// prompt for an optional path.
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				path, repo, from := a.Path("path"), a.String("repo"), a.String("from")
				switch {
				case path != "" && repo != "":
					return Result{}, InvalidArg("repo", "give a folder or a repository, not both")
				case from != "" && (path != "" || repo != ""):
					return Result{}, InvalidArg("from", "names the dialog's tab, which a folder or a repository does without")
				case repo != "":
					project, err := clone(ctx, repo, nil)
					if err != nil {
						return Result{}, err
					}
					return addedResult("cloned "+project.GetName()+" into "+project.GetPath()+" ("+project.GetId()+")", project)
				case path == "":
					return dialog.add(ctx, uctx, AddProjectTabs[from])
				}
				res, err := projects.Register(ctx, connect.NewRequest(&v1.RegisterProjectRequest{Path: path}))
				if err != nil {
					return Result{}, err
				}
				project := res.Msg.GetProject()
				return addedResult("registered "+project.GetName()+" ("+project.GetId()+")", project)
			},
		},
		dialog.added(),
	)
}

// addedResult is project.add's answer for a project added from a folder or a repository.
func addedResult(msg string, p *v1.Project) (Result, error) {
	summary := publicrecord.Project(p)
	return Result{Message: msg, JSON: pageapi.ProjectAdded{ProjectSummary: &summary}}, nil
}
