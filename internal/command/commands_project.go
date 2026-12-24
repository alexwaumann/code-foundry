package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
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
	CleanupWorktrees(context.Context, *connect.Request[v1.CleanupWorktreesRequest]) (*connect.Response[v1.CleanupWorktreesResponse], error)
	Refresh(ctx context.Context, id string) error
	List(context.Context) ([]*v1.Project, error)
	InitGit(ctx context.Context, id string) (*v1.Project, error)
	Rename(ctx context.Context, id, name string) (*v1.Project, error)
	SetIncludeIgnored(ctx context.Context, id string, patterns []string) (*v1.Project, error)
}

func hasProject(c Context) bool { return c.ActiveProjectID != "" }

func hasWorktree(c Context) bool { return c.ActiveProjectID != "" && c.ActiveWorktreePath != "" }

// NotGitFunc reports whether the context's worktree (else project) belongs to a
// registered project that is not a git repository. Worktree, git and pull request
// commands are unavailable there; project.git.init is available only there. A nil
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

// unregisterConfirm is project.unregister's question about the project named name.
func unregisterConfirm(name string) string {
	return "Remove project " + name + " from Code Foundry? Its actions, display name, include patterns and workspace " +
		"memberships are deleted, and adding it again does not bring them back. On disk, only clean worktrees Code Foundry " +
		"made that no thread uses are deleted (branches stay). Its threads lose their worktree."
}

// RegisterProject registers project.list, project.unregister, project.worktree.new, project.worktree.remove,
// project.branch.delete, project.refresh, project.git.init, project.rename and
// project.files.include. Adding a project is project.add
// (commands_project_add.go).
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
			Description:  "List registered projects: name, id and path, one per line. --project and the other project commands take the id or the name.",
			Category:     "Project",
			NoKeybinding: true,
			Run: func(ctx context.Context, _ Context, _ Args) (Result, error) {
				// One read, which the text shows and --json is.
				list, err := readOperation[pageapi.ProjectListResult](ctx, r, "project.list", nil)
				if err != nil {
					return Result{}, err
				}
				if len(list.Items) == 0 {
					return Result{Message: "no projects", JSON: list}, nil
				}
				lines := make([]string, len(list.Items))
				for i, p := range list.Items {
					lines[i] = fmt.Sprintf("%s (%s) %s", p.Name, p.ID, p.Path)
					if !p.Git {
						lines[i] += " (no git)"
					}
				}
				return Result{Message: strings.Join(lines, "\n"), JSON: list}, nil
			},
		},
		Command{
			Name:         "project.unregister",
			JSON:         NoJSON,
			Title:        "Remove Project",
			Description:  "Stop tracking a project. The worktrees Code Foundry made for it that no thread uses and that are clean are removed (never a branch); nothing else on disk is touched.",
			Category:     "Project",
			Args:         []ArgSpec{projectArg},
			When:         hasProject,
			Confirm:      unregisterConfirm("{project}"),
			ConfirmLabel: "Remove",
			// The GUI passes the id: the question names the project.
			DynamicConfirm: func(ctx context.Context, _ Context, a Args) string {
				return unregisterConfirm(r.projectNamer(ctx)(a.String("project")))
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				id := a.String("project")
				if err := b.Unregister(ctx, id); err != nil {
					return Result{}, err
				}
				return Result{Message: "unregistered " + id}, nil
			},
		},
		Command{
			Name:        "project.worktree.new",
			JSON:        worktreeJSON,
			Title:       "New Worktree",
			Description: "Create a worktree for a branch, creating the branch from base when it does not exist.",
			Category:    "Project",
			Args: []ArgSpec{
				projectArg,
				{Name: "branch", Type: String, Required: true, Description: "Branch to check out"},
				{Name: "base", Type: String, Description: "Ref to branch from (default: the default branch; a branch name means origin's copy, fetched, unless the local branch is ahead of it; the local branch with base-from-origin no or projects.base_from_origin off)"},
				{Name: "fetch", Type: Bool, Default: "true", Description: "Fetch the remote base branch first (bounded; a failed fetch uses the local copy; never with base-from-origin no or projects.base_from_origin off)"},
				baseFromOriginArg,
			},
			When:           func(c Context) bool { return hasProject(c) && !notGit(c) },
			WhyUnavailable: notGit.whyNotGit,
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				fromOrigin, err := baseFromOrigin(a)
				if err != nil {
					return Result{}, err
				}
				wt, err := b.CreateWorktree(ctx, CreateWorktreeParams{
					ProjectID:      a.String("project"),
					Branch:         a.String("branch"),
					BaseRef:        a.String("base"),
					Fetch:          a.Bool("fetch"),
					BaseFromOrigin: fromOrigin,
				})
				if err != nil {
					return Result{}, err
				}
				return worktreeResult(ctx, r, "created worktree "+wt.GetPath()+" on "+wt.GetBranch(), a.String("project"), wt.GetPath())
			},
		},
		Command{
			Name:  "project.worktree.remove",
			JSON:  NoJSON,
			Title: "Remove Worktree",
			Description: "Remove a worktree from disk, optionally deleting its branch (only when merged into the default branch; " +
				"an unmerged one is kept and the command says so). Refused while a thread is on it, a terminal is open in it or a " +
				"workspace has it; --force removes it anyway and deletes an unmerged branch." + forceNote,
			Category: "Project",
			Args: []ArgSpec{
				{Name: "project", Type: String, Context: ContextProject, ID: ProjectID, Description: ProjectRefHelp + " (default: the project the worktree is registered in)"},
				{Name: "path", Type: Path, Required: true, Context: ContextWorktree, Description: "Worktree path"},
				{Name: "delete-branch", Type: Bool, Description: "Also delete the branch when it is merged into the default branch (with --force: always)"},
				{Name: "force", Type: Bool, Description: "Remove even with uncommitted changes, deleting them (without it: asked), or while a thread, terminal or workspace uses it; with --delete-branch, delete an unmerged branch too"},
			},
			// The project may be left out: the path names it (inside a thread, --path
			// alone was "not available in this context").
			When:           func(c Context) bool { return hasActiveWorktree(c) && !notGit(c) },
			WhyUnavailable: whyNoWorktree(notGit),
			Confirm:        "Remove worktree {path}? This deletes files on disk.",
			ConfirmLabel:   "Remove",
			DynamicConfirm: func(_ context.Context, _ Context, a Args) string {
				if !a.Bool("delete-branch") || a.Bool("force") {
					return ""
				}
				return "Remove worktree " + a.Path("path") + " and delete its branch? This deletes files on disk. " +
					"A branch with commits not in the default branch is kept."
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				path := a.Path("path")
				project, err := worktreeProject(ctx, b, a.String("project"), path)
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
						return Result{}, deleteWorkConfirm("project.worktree.remove", wts, withBranch(a, "the worktree"))
					}
					return Result{}, err
				}
				return Result{Message: "removed worktree " + path}, nil
			},
		},
		Command{
			Name:        "project.refresh",
			JSON:        NoJSON,
			Title:       "Refresh Project Status",
			Description: "Re-read git status now, for one project or all of them.",
			Category:    "Project",
			Args: []ArgSpec{
				{Name: "project", Type: String, Context: ContextProject, ID: ProjectID, Description: ProjectRefHelp + " (default: all)"},
			},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				id := a.String("project")
				if err := b.Refresh(ctx, id); err != nil {
					return Result{}, err
				}
				if id == "" {
					return Result{Message: "refreshed all projects"}, nil
				}
				return Result{Message: "refreshed " + id}, nil
			},
		},
		gitInitCommand(r, b, projectArg, notGit),
		branchDeleteCommand(r, b, notGit),
		renameCommand(r, b, projectArg),
		includeCommand(r, b, projectArg),
	)...)
}
