package command

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// CloneFunc clones a github.com repository named by ref (owner/repo or an
// https://github.com URL) into the projects directory and registers it: ProjectService.Clone
// without the stream. progress gets every output line. A malformed ref is
// InvalidArgument. The daemon wires the ProjectService handler's CloneRef.
type CloneFunc func(ctx context.Context, ref string, progress func(*v1.CloneProgress)) (*v1.Project, error)

// ViewProjectAdd is the ShowView name that opens the Add Project dialog: project.add with ask.
// Its "tab" param is the dialog's tab that the caller named (AddProjectTabs), none for the first.
// For a caller that waits it has an "id" and a "window" too: only that window shows it, and
// answers with dialog.answered.
const ViewProjectAdd = "project.add"

// AddProjectTabs are the values of project.add --from, and the Add Project dialog's tabs that
// they open.
var AddProjectTabs = map[string]string{"folder": "local", "github": "github", "new": "new"}

// AddProjectDialog reads what the user added in the Add Project dialog, for its answer.
type AddProjectDialog struct {
	Projects   ProjectLister
	Workspaces WorkspaceLister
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

// RegisterProjectAdd registers project.add: with a folder it registers it through
// projects.Register, with a repository it clones it first, and with ask it opens the Add Project
// dialog, whose answer dialog reads. A nil projects makes project.add with a folder fail with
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
				"~/.code-foundry/projects/<owner>/<repo> and adds it (refused when that folder exists). With --ask it " +
				"opens the Add Project dialog in the app, on the tab that --from names, waits until the user adds something " +
				"there, and answers with what was added; with --repo too, the GitHub tab shows that repository, and the " +
				"clone waits for the user's click there. A clone that the user starts there may outlast the call: the call " +
				"then ends as running, the dialog goes on, and project.list shows the project once it is added.",
			Dialog: &AppDialog{
				View: ViewProjectAdd, Name: "the Add Project dialog", Shows: "project.list", Threads: true,
				Params: func(_ context.Context, _ Context, a Args) (map[string]string, error) {
					// The dialog asks for the folder: a call that has one needs no ask.
					if a.Given("path") {
						return nil, InvalidArg("path", "a call with path adds it without the Add Project dialog: leave out ask")
					}
					if a.Given("repo") {
						return repoParams(a)
					}
					if tab := AddProjectTabs[a.String("from")]; tab != "" {
						return map[string]string{"tab": tab}, nil
					}
					return nil, nil
				},
				Resolve: dialog.added,
			},
			Category: "Project",
			Args: []ArgSpec{
				{Name: "path", Type: Path, Positional: true,
					Description: "Project folder to add without the dialog (a git repository or any folder under home)"},
				{Name: "repo", Type: String, Description: "A repository to clone and add: owner/repo or https://github.com/owner/repo; with ask, the one the dialog's GitHub tab shows"},
				{Name: "from", Type: Enum, Enum: []string{"folder", "github", "new"},
					Description: "With ask: the Add Project dialog's tab to open on, a folder on this Mac, a repository on GitHub, or a new project"},
			},
			// The dialog calls ProjectService.Register and Clone itself, and answers with what it added
			// (Resolve). The palette does not prompt for an optional path.
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				path, repo, from := a.Path("path"), a.String("repo"), a.String("from")
				switch {
				case path != "" && repo != "":
					return Result{}, InvalidArg("repo", "give a folder or a repository, not both")
				case from != "":
					return Result{}, InvalidArg("from", "names the Add Project dialog's tab: pass it with ask")
				case repo != "":
					project, err := clone(ctx, repo, nil)
					if err != nil {
						return Result{}, err
					}
					return addedResult("cloned "+project.GetName()+" into "+project.GetPath()+" ("+project.GetId()+")", project)
				case path == "":
					return Result{}, InvalidArg("path", "give a folder or a repository (--repo), or pass ask for the Add Project dialog")
				}
				res, err := projects.Register(ctx, connect.NewRequest(&v1.RegisterProjectRequest{Path: path}))
				if err != nil {
					return Result{}, err
				}
				project := res.Msg.GetProject()
				return addedResult("registered "+project.GetName()+" ("+project.GetId()+")", project)
			},
		},
	)
}

// repoParams opens the dialog's GitHub tab on the repository that a call with ask gave, looked
// up: the clone is still the user's click there, so that a page, which clones nothing (pr.task),
// can hand the user the repository it needs.
func repoParams(a Args) (map[string]string, error) {
	if from := a.String("from"); from != "" && from != "github" {
		return nil, InvalidArg("from", "a repository is shown on the GitHub tab: leave out from, or pass github")
	}
	repo := a.String("repo")
	if _, _, err := gh.ParseRepoRef(repo); err != nil {
		return nil, InvalidArg("repo", "%s", strings.TrimPrefix(err.Error(), gh.ErrInvalidArgument.Error()+": "))
	}
	return map[string]string{"tab": AddProjectTabs["github"], "repo": repo}, nil
}

// addedResult is project.add's answer for a project added from a folder or a repository.
func addedResult(msg string, p *v1.Project) (Result, error) {
	summary := publicrecord.Project(p)
	return Result{Message: msg, JSON: pageapi.ProjectAdded{ProjectSummary: &summary}}, nil
}
