package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// CreateWorktreeParams is what Project.CreateWorktree takes.
type CreateWorktreeParams struct {
	ProjectID string
	// Branch to check out. Created from BaseRef when it does not exist.
	Branch string
	// Ref to branch from when creating. Defaults to the default branch. With
	// projects.BaseFromOrigin (default on) the default branch, or a BaseRef that is
	// a bare branch name, is origin's copy (fetched first) unless the local branch is
	// ahead of it (a diverged one counts), then the local branch; the local branch when
	// origin has no such branch. Off: the local default branch and BaseRef exactly as
	// given. A remote-tracking ref, tag, sha or expression is used as given.
	BaseRef string
	// Fetch the remote branch the new branch may start from first (origin's copy of a
	// bare name, before comparing it with the local branch, or a remote-tracking
	// BaseRef), or the branch itself when only origin has it. Bounded; a failed fetch
	// is logged and the stale ref is used. With projects.BaseFromOrigin off a new
	// branch's start point is not fetched; a branch only origin has still is.
	Fetch bool
	// Overrides projects.BaseFromOrigin for this call: true is the rule (origin's
	// copy of the default branch or a bare branch name, fetched with fetch, unless the
	// local branch is ahead of it), false the local branch, BaseRef used as typed and
	// the new branch's start point not fetched. Unset: the setting.
	BaseFromOrigin *bool
}

// DeleteBranchParams is what Project.DeleteBranch takes.
type DeleteBranchParams struct {
	ProjectID string
	Branch    string
	// Delete it whatever it holds (unmerged work is lost). Without it the local branch,
	// and with remote origin's copy (fetched first), must be merged into origin/<default>
	// (else the local default branch): reachable from it, or its changes landed there as
	// a rebased or squash-merged copy. Otherwise nothing is deleted (FailedPrecondition
	// naming the unmerged commits).
	Force bool
	// Also `git push origin --delete <branch>`, leased on the tip that was checked. A
	// branch origin does not have is not an error. Without force the open pull requests on
	// GitHub that are based on it get the default branch as their base first, as deleting
	// their base would close them for good; if they cannot, nothing is deleted
	// (FailedPrecondition). With force GitHub closes them.
	Remote bool
}

// DeleteBranchResult is what Project.DeleteBranch gives.
type DeleteBranchResult struct {
	// Whether the local branch existed and was deleted; whether origin's was.
	LocalDeleted  bool
	RemoteDeleted bool
	// The open pull requests that were based on origin's branch: those given MovedTo as their
	// base before it went, and those that GitHub closes with it (force, as far as GitHub told).
	MovedPullRequests  []int32
	MovedTo            string
	ClosedPullRequests []int32
	// The commits the branch was at where it went, at which its undo makes it again: origin's
	// is "" only when force went on without reading it.
	LocalCommit, RemoteCommit string
}

// RestoreBranchParams is what Project.RestoreBranch takes: the branch, and the commits to make it
// again at here and on origin ("" leaves that side alone).
type RestoreBranchParams struct {
	ProjectID, Branch, Commit, OriginCommit string
}

// RestoreBranchResult is where Project.RestoreBranch made the branch again.
type RestoreBranchResult struct {
	Local, Remote bool
}

// RemoveWorktreeParams is what Project.RemoveWorktree takes.
type RemoveWorktreeParams struct {
	ProjectID string
	Path      string
	// Also delete the worktree's branch: only when it is merged into the default branch
	// (as DeleteBranch decides) unless force. A branch kept is a FailedPrecondition
	// returned after the worktree is removed.
	DeleteBranch bool
	// Remove it even with uncommitted changes (deleting them), while a thread, a running
	// terminal or a workspace holds it, and delete its branch even when unmerged.
	Force bool
}

// ProjectBackend is what the project.* commands need of internal/api's Project (see
// TerminalBackend). Other commands take the few methods they call (ProjectLister,
// WorktreeCreator, ...).
type ProjectBackend interface {
	Register(context.Context, *connect.Request[v1.RegisterProjectRequest]) (*connect.Response[v1.RegisterProjectResponse], error)
	InspectFolder(context.Context, *connect.Request[v1.InspectFolderRequest]) (*connect.Response[v1.InspectFolderResponse], error)
	Unregister(ctx context.Context, id string) error
	CreateWorktree(context.Context, CreateWorktreeParams) (*v1.Worktree, error)
	RemoveWorktree(context.Context, RemoveWorktreeParams) error
	DeleteBranch(context.Context, DeleteBranchParams) (*DeleteBranchResult, error)
	// RestoreBranch makes a deleted branch again (git.branch.restore, the way back of
	// git.branch.delete's undo).
	RestoreBranch(context.Context, RestoreBranchParams) (*RestoreBranchResult, error)
	// BranchStands is how a branch that git.branch.delete took stands now, beside that delete.
	BranchStands(context.Context, project.BranchGone) (undo.Where, string)
	// LostCommits counts the commits that deleting a branch would lose, from what is here
	// (git.branch.delete's question).
	LostCommits(ctx context.Context, projectID, branch string, remote bool) (int, error)
	CleanupWorktrees(context.Context, *connect.Request[v1.CleanupWorktreesRequest]) (*connect.Response[v1.CleanupWorktreesResponse], error)
	List(context.Context) ([]*v1.Project, error)
	InitGit(ctx context.Context, id string) (*v1.Project, error)
	Rename(ctx context.Context, id, name string) (*v1.Project, error)
	SetIncludeIgnored(ctx context.Context, id string, patterns []string) (*v1.Project, error)
	// Locate points a project at the folder it moved to (project.locate).
	Locate(ctx context.Context, id, path string) (Located, error)
	// Locatable is why Locate would refuse the project whatever folder it is given: nil when
	// project.locate's folder step may open for it.
	Locatable(id string) error
	// Refresh reads a project's Git status again now (git.fetch --project).
	Refresh(ctx context.Context, id string) error
	// WorktreeDetail is a worktree's changed files against its base, kept fresh while asked for
	// (worktree.detail).
	WorktreeDetail(ctx context.Context, projectID, path string) (*v1.WorktreeDetail, error)
	// ProjectRemovals back project.remove's undo.
	ProjectRemovals
}

func hasProject(c Context) bool { return c.ActiveProjectID != "" }

// NotGitFunc reports whether the context's worktree (else project) belongs to a
// registered project that is not a git repository. Worktree, git and pull request
// commands are unavailable there; git.init is available only there. A nil
// NotGitFunc means never (every project is git).
type NotGitFunc func(Context) bool

// notGitReason is why git commands are unavailable in a project without git.
const notGitReason = "project is not a git repository"

func (f NotGitFunc) or() NotGitFunc {
	if f == nil {
		return func(Context) bool { return false }
	}
	return f
}

// whyNotGit explains an unavailable git command once a project is known.
func (f NotGitFunc) whyNotGit(c Context) string {
	if (c.ActiveProjectID != "" || c.ActiveWorktreePath != "") && f(c) {
		return notGitReason
	}
	return ""
}

// unregisterConfirm is project.remove's question about the project named name.
func unregisterConfirm(name string) string {
	return "Remove “" + name + "” from Code Foundry?"
}

// unregisterDetail is the text under project.remove's question. The clean worktrees that the app
// made and no thread uses go too: they hold nothing that is not on a branch, and the branches stay.
const unregisterDetail = "Its actions, settings and places in workspaces are deleted. Adding it again does not bring them back. " +
	"The folder stays where it is. Threads in it lose their worktree."

// unregisterDetailUnread is that text for a project whose folder cannot be read, such as one the
// user moved: there is no folder to stay where it is.
const unregisterDetailUnread = "Its actions, settings and places in workspaces are deleted. Adding it again does not bring them back. " +
	"Nothing on disk is touched. Threads in it lose their worktree."

// unregisterDetailOf is project.remove's detail for project id: unregisterDetailUnread when
// project.list says that its folder cannot be read.
func unregisterDetailOf(ctx context.Context, r *Registry, id string) string {
	list, err := readOperation[pageapi.ProjectListResult](ctx, r, "project.list", nil)
	if err != nil {
		return unregisterDetail
	}
	for _, p := range list.Items {
		if p.ID == id && p.Error != "" {
			return unregisterDetailUnread
		}
	}
	return unregisterDetail
}

// RegisterProject registers project.list, project.remove, worktree.new, worktree.delete,
// git.branch.delete, git.init, project.rename and project.edit. Adding a project is project.add
// (commands_project_add.go), and git.fetch reads a project's status again (commands_gitops.go).
func RegisterProject(r *Registry, b ProjectBackend, notGit NotGitFunc) error {
	notGit = notGit.or()
	projectArg := ArgSpec{Name: "project", Type: String, Required: true, Context: ContextProject, ID: ProjectID, Description: ProjectRefHelp}
	r.SetRefResolver(ProjectID, func(ctx context.Context, _, ref string) (string, error) { return projectRef(ctx, b, ref, false) })
	r.SetProjectNames(func(ctx context.Context) (map[string]string, error) {
		res, err := b.List(ctx)
		if err != nil {
			return nil, err
		}
		names := make(map[string]string, len(res))
		for _, p := range res {
			names[p.GetId()] = p.GetName()
		}
		return names, nil
	})
	return r.RegisterAll(needs(b,
		Command{
			Name:         "project.list",
			JSON:         reflect.TypeFor[pageapi.ProjectListResult](),
			NoPalette:    true,
			ReadOnly:     true,
			Title:        "List Projects",
			Description:  "List registered projects, or one: name, id and path, one per line. --project and the other project commands take the id or the name.",
			Category:     "Project",
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "project", Type: String, Positional: true, ID: ProjectID, Description: "Only this project: " + ProjectRefHelp},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				// One read, which the text shows and --json is.
				list, err := readOnce[pageapi.ProjectListResult](ctx, r, uctx, "project.list", a, nil)
				if err != nil {
					return Result{}, err
				}
				if len(list.Items) == 0 {
					return Result{Message: "no projects", JSON: list}, nil
				}
				lines := make([]string, len(list.Items))
				for i, p := range list.Items {
					lines[i] = fmt.Sprintf("%s (%s) %s", p.Name, p.ID, p.Path)
					// A folder that cannot be read says why, first: whether it has git is not known then.
					switch {
					case p.Error != "":
						lines[i] += " (" + p.Error + ")"
					case !p.Git:
						lines[i] += " (no git)"
					}
				}
				return Result{Message: strings.Join(lines, "\n"), JSON: list}, nil
			},
		},
		Command{
			Name: "project.remove",
			// pr.get: whether a project has its GitHub repository decides if a new thread clones it (work).
			Page:          &PageAction{Changes: []string{"action.list", "action.output", "action.runs", "diff.file", "diff.get", "git.branch.list", "pr.get", "project.list", "undo.list", "workspace.list", "worktree.list"}},
			JSON:          NoJSON,
			Title:         "Remove Project",
			Description:   "Stop tracking a project. The worktrees Code Foundry made for it that no thread uses and that are clean are removed (never a branch), once its undo can no longer bring it back; nothing else on disk is touched. Its undo brings back the project, its actions and its places in workspaces.",
			Category:      "Project",
			Args:          []ArgSpec{picked(positional(projectArg), PickProject)},
			When:          hasProject,
			Confirm:       unregisterConfirm("{project}"),
			ConfirmDetail: unregisterDetail,
			ConfirmLabel:  "Remove project",
			// The GUI passes the id: the question names the project.
			DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
				id := a.String("project")
				return unregisterConfirm(legible(r.projectNamer(ctx)(id))), unregisterDetailOf(ctx, r, id)
			},
			// Its undo puts everything back but running action runs, which its plan names: where it
			// names none and the toast shows, nothing asks first.
			Undo:          projectRemoveUndo(b),
			SpeaksForUser: true,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				id := a.String("project")
				if err := b.Unregister(ctx, id); err != nil {
					return Result{}, err
				}
				return Result{Message: "removed project " + id}, nil
			},
		},
		Command{
			Name: "worktree.new",
			Page: &PageAction{
				Changes: []string{"diff.file", "diff.get", "git.branch.list", "worktree.list"},
				// A fetch and git worktree add get 5 minutes.
				Takes: 6 * time.Minute,
			},
			JSON:        worktreeJSON,
			Title:       "New Worktree",
			Description: "Create a worktree for a branch, creating the branch from base when it does not exist.",
			// Under Project in the palette, where it was before 1.0.0.
			Category: "Project",
			Args: []ArgSpec{
				{Name: "branch", Type: String, Required: true, Positional: true, Description: "Branch to check out"},
				projectArg,
				{Name: "base", Type: String, Description: "Ref to branch from (default: the default branch; a branch name means origin's copy, fetched, unless the local branch is ahead of it; the local branch with base-from-origin no or projects.base_from_origin off)"},
				baseFromOriginArg,
			},
			When:           func(c Context) bool { return hasProject(c) && !notGit(c) },
			WhyUnavailable: notGit.whyNotGit,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				fromOrigin, err := baseFromOrigin(a)
				if err != nil {
					return Result{}, err
				}
				// The base is fetched first (bounded; a failed fetch uses the local copy), unless
				// it is the local branch (base-from-origin no or projects.base_from_origin off).
				wt, err := b.CreateWorktree(ctx, CreateWorktreeParams{
					ProjectID:      a.String("project"),
					Branch:         a.String("branch"),
					BaseRef:        a.String("base"),
					Fetch:          true,
					BaseFromOrigin: fromOrigin,
				})
				if err != nil {
					return Result{}, err
				}
				return worktreeResult(ctx, r, "created worktree "+wt.GetPath()+" on "+wt.GetBranch(), a.String("project"), wt.GetPath())
			},
		},
		Command{
			Name: "worktree.delete",
			Page: &PageAction{
				Changes: []string{"diff.file", "diff.get", "git.branch.list", "worktree.list"},
				// git worktree remove gets 5 minutes, for a checkout of many files.
				Takes: 6 * time.Minute,
			},
			JSON:  NoJSON,
			Title: "Remove Worktree",
			Description: "Delete a worktree's folder, optionally deleting its branch (only when merged into the default branch; " +
				"an unmerged one is kept and the command says so). Refused while a thread is on it, a terminal is open in it or a " +
				"workspace has it; --force removes it anyway and deletes an unmerged branch." + forceNote,
			// Under Project in the palette, where it was before 1.0.0.
			Category: "Project",
			Args: []ArgSpec{
				{Name: "worktree", Type: Path, Required: true, Positional: true, Context: ContextWorktree, Pick: PickWorktree, Description: "Worktree path"},
				{Name: "delete-branch", Type: Bool, Description: "Also delete the branch when it is merged into the default branch (with --force: always)"},
				{Name: "force", Type: Bool, Description: "Remove even with uncommitted changes, deleting them (without it: asked), or while a thread, terminal or workspace uses it; with --delete-branch, delete an unmerged branch too"},
			},
			// The worktree names its project.
			When:           func(c Context) bool { return hasActiveWorktree(c) && !notGit(c) },
			WhyUnavailable: whyNoWorktree(notGit),
			Confirm:        "Remove worktree {worktree}? This deletes files on disk.",
			ConfirmLabel:   "Remove",
			DynamicConfirm: func(_ context.Context, _ Context, a Args) (string, string) {
				if !a.Bool("delete-branch") || a.Bool("force") {
					return "", ""
				}
				return "Remove worktree " + a.Path("worktree") + " and delete its branch? This deletes files on disk. " +
					"A branch with commits not in the default branch is kept.", ""
			},
			// With ask: the window's Remove Worktree dialog, as its own Remove worktree opens it, on
			// what the call gives. The dialog is the question, so its own run answers it yes.
			Dialog: &AppDialog{
				View: ViewWorktreeDelete, Name: "the Remove Worktree dialog", Shows: "worktree.list",
				Params: func(ctx context.Context, _ Context, a Args) (map[string]string, error) {
					project, path, err := removableWorktree(ctx, b, a.Path("worktree"))
					if err != nil {
						return nil, err
					}
					params := map[string]string{"project": project, "worktree": path}
					for _, name := range []string{"delete-branch", "force"} {
						if a.Bool(name) {
							params[name] = "true"
						}
					}
					return params, nil
				},
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				path := a.Path("worktree")
				project, err := worktreeProject(ctx, b, "", path)
				if err != nil {
					return Result{}, err
				}
				if err := b.RemoveWorktree(ctx, RemoveWorktreeParams{
					ProjectID:    project,
					Path:         path,
					DeleteBranch: a.Bool("delete-branch"),
					Force:        a.Bool("force"),
				}); err != nil {
					if wts := uncommittedOf(err); wts != nil && !a.Bool("force") {
						return Result{}, deleteWorkConfirm("worktree.delete", wts, withBranch(a, "the worktree"))
					}
					return Result{}, err
				}
				return Result{Message: "removed worktree " + path}, nil
			},
		},
		gitInitCommand(r, b, projectArg, notGit),
		branchDeleteCommand(r, b, notGit),
		branchRestoreCommand(b, notGit),
		renameCommand(r, b, projectArg),
		editCommand(r, b, projectArg),
		locateCommand(b, projectArg),
		worktreeDetailCommand(b, projectArg),
		projectRestoreCommand(b),
	)...)
}

// ViewWorktreeDelete is the ShowView of worktree.delete with ask: the Remove Worktree dialog for
// the "worktree" of the "project", which deletes its branch too with "delete-branch" and removes it
// while something holds it with "force", as the call gave them.
const ViewWorktreeDelete = "worktree.delete"

// removableWorktree is the project of the worktree at path and the path as the project has it, a
// worktree that worktree.delete may remove: not the project's main checkout, which only Remove
// Project lets go of.
func removableWorktree(ctx context.Context, b ProjectLister, path string) (project, worktree string, err error) {
	res, err := b.List(ctx)
	if err != nil {
		return "", "", err
	}
	id, at, ok := ownerWorktree(res, "", realPath(path), "")
	if !ok {
		return "", "", noWorktree(path)
	}
	for _, r := range res {
		for _, w := range r.GetWorktrees() {
			if r.GetId() == id && w.GetPath() == at && w.GetIsMain() {
				return "", "", InvalidArg("worktree", "%s is the main checkout of %s, which worktree.delete does not remove: project.remove stops tracking the project", path, r.GetName())
			}
		}
	}
	return id, at, nil
}
