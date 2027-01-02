package command

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// WorktreeCleaner lists the projects and removes one's landed worktrees. It cannot remove a
// worktree the cleanup rule keeps.
type WorktreeCleaner interface {
	ProjectLister
	CleanupWorktrees(context.Context, *connect.Request[v1.CleanupWorktreesRequest]) (*connect.Response[v1.CleanupWorktreesResponse], error)
}

// ProjectCleanupDeps are worktree.cleanup's dependencies.
type ProjectCleanupDeps struct {
	// Project resolves the project and removes worktrees (ProjectService.CleanupWorktrees).
	// Nil makes the command fail with Unimplemented.
	Project WorktreeCleaner
	// GitOps fetches first, the same operation git.fetch runs (so the GUI shows its
	// toast). Nil makes the command fail with Unimplemented.
	GitOps GitOpsBackend
	// NotGit makes the command unavailable in a project without git.
	NotGit NotGitFunc
}

// cleanupConfirm is the prompt when the dry run failed or named nothing (Run then
// reports what it removed after the fetch).
const cleanupConfirm = "Fetch {project} and remove the worktrees Code Foundry made whose work is already in the default branch? Branches are kept."

// RegisterProjectCleanup registers worktree.cleanup: reclaim the disk space of
// worktrees whose work is already in origin/<default>. A worktree goes only when it is
// not the main one, made by Code Foundry (recorded when made; a `git worktree add` under
// its worktrees directory does not count), on a branch, without staged, modified,
// untracked or conflicted files, not made in the last 10 minutes with no commit since,
// its work is in origin/<default> (its branch is, or a rebased or squash-merged copy of
// its changes is), and no thread (but an archived one), running terminal or workspace
// holds it. The confirmation lists what would go, each with a short why; the result
// names what went. Nothing about the worktrees kept: a worktree with uncommitted work is
// never cleaned up (worktree.delete deletes it, asking first). It fetches first
// and the daemon checks again after the fetch; removal is `git worktree remove` without
// --force, and branches are never deleted.
func RegisterProjectCleanup(r *Registry, d ProjectCleanupDeps) error {
	projectB := d.Project
	ops := d.GitOps
	notGit := d.NotGit.or()
	cleanup := func(ctx context.Context, a Args, dry bool) (*v1.CleanupWorktreesResponse, error) {
		res, err := projectB.CleanupWorktrees(ctx, connect.NewRequest(&v1.CleanupWorktreesRequest{
			Project: a.String("project"), DryRun: dry,
		}))
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}
	return r.RegisterAll(needs(projectB, needs(ops, Command{
		Name: "worktree.cleanup",
		Page: &PageAction{
			Changes: []string{"worktree.list"},
			// A fetch, then each checkout as worktree.delete.
			Takes: 10 * time.Minute,
		},
		JSON:  reflect.TypeFor[pageapi.CleanedWorktrees](),
		Title: "Clean Up Worktrees",
		Description: "Fetch, then remove the project's worktrees whose work is in origin/<default>: " +
			"made by Code Foundry (not by hand), clean, merged (or a rebased/squashed copy), not new and empty (10 min), " +
			"no thread (archived aside) with it as its cwd or a checkout of its projects, and no terminal in it. " +
			"Without --yes: lists what goes. With --worktree, only those of them go. Reports only what it removed. Branches are kept. " +
			"A worktree with uncommitted work is never cleaned up: remove it with worktree.delete.",
		// Under Project in the palette, where it was before 1.0.0.
		Category: "Project",
		Args: []ArgSpec{
			{Name: "project", Type: String, Required: true, Context: ContextProject, ID: ProjectID, Positional: true, Pick: PickProject, Description: ProjectRefHelp},
			{Name: "worktree", Type: Path, Repeatable: true, Description: "Only these of the worktrees that would go (repeat the flag for more); the others stay"},
		},
		When:           func(c Context) bool { return hasProject(c) && !notGit(c) },
		WhyUnavailable: notGit.whyNotGit,
		Confirm:        cleanupConfirm,
		ConfirmLabel:   "Clean up",
		// Without a dry run's list, the question names the project rather than its id.
		DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
			if res, err := cleanup(ctx, a, true); err == nil {
				if p := cleanupPrompt(onlyPicked(res, pickedWorktrees(a))); p != "" {
					return p, ""
				}
			}
			return strings.ReplaceAll(cleanupConfirm, "{project}", r.projectNamer(ctx)(a.String("project"))), ""
		},
		// With ask: the window's Clean Up Worktrees dialog, as the project menu opens it, where the user
		// picks which go. The dialog is the question, so its own run answers it yes. With nothing that
		// would go there is nothing to ask: no dialog opens, and the call answers as a run that found
		// nothing does, ok with none removed, so that a caller tells it from a window that could not
		// show the dialog by the result rather than guessing from a code.
		Dialog: &AppDialog{
			View: ViewWorktreeCleanup, Name: "the Clean Up Worktrees dialog", Shows: "worktree.list",
			Params: func(ctx context.Context, _ Context, a Args) (map[string]string, error) {
				dry, err := cleanup(ctx, a, true)
				if err != nil {
					return nil, err
				}
				// A pick that would not go is the caller's mistake, also when none would.
				picked := pickedWorktrees(a)
				if err := picksGo(dry, picked); err != nil {
					return nil, err
				}
				if len(dry.GetRemoved()) == 0 {
					return nil, NothingToAsk(Result{Message: cleanupMessage(dry), JSON: worktreeCleanupOf(dry)})
				}
				params := map[string]string{"project": dry.GetProjectId()}
				if len(picked) > 0 {
					params["worktree"] = strings.Join(picked, "\n")
				}
				return params, nil
			},
			// The dialog's own look found none that would go by the time it showed (another run
			// removed them): the same answer.
			Nothing: func(params map[string]string) Result { return nothingToClean(params["project"]) },
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			// The dry run resolves the repository (name or id) and fails early for an
			// unknown one, before anything is fetched.
			dry, err := cleanup(ctx, a, true)
			if err != nil {
				return Result{}, err
			}
			picked := pickedWorktrees(a)
			if err := picksGo(dry, picked); err != nil {
				return Result{}, err
			}
			main, hasOrigin, err := fetchTarget(ctx, projectB, dry.GetProjectId())
			if err != nil {
				return Result{}, err
			}
			if hasOrigin {
				res, err := ops.Fetch(ctx, main, "", "")
				if _, err := opResult(res, err); err != nil {
					// Without fresh remote refs nothing is removed.
					return Result{}, err
				}
			}
			if len(picked) == 0 {
				res, err := cleanup(ctx, a, false)
				if err != nil {
					return Result{}, err
				}
				return Result{Message: cleanupMessage(res), JSON: worktreeCleanupOf(res)}, nil
			}
			// Each picked one again, as the rule has it after the fetch: one that it keeps now stays,
			// and the message says why.
			res := &v1.CleanupWorktreesResponse{ProjectId: dry.GetProjectId()}
			var kept []string
			for _, path := range picked {
				one, err := projectB.CleanupWorktrees(ctx, connect.NewRequest(&v1.CleanupWorktreesRequest{Project: dry.GetProjectId(), Path: path}))
				if ce := (*connect.Error)(nil); errors.As(err, &ce) && ce.Code() == connect.CodeFailedPrecondition {
					kept = append(kept, ce.Message())
					continue
				}
				if err != nil {
					return Result{}, err
				}
				res.Removed = append(res.Removed, one.Msg.GetRemoved()...)
			}
			msg := cleanupMessage(res)
			if len(kept) > 0 {
				msg += "; kept " + strings.Join(kept, "; ")
			}
			return Result{Message: msg, JSON: worktreeCleanupOf(res)}, nil
		},
	})...)...)
}

// ViewWorktreeCleanup is the ShowView of worktree.cleanup with ask: the Clean Up Worktrees dialog for
// the "project", on the worktrees that the call picked ("worktree", a line each) when it did.
const ViewWorktreeCleanup = "worktree.cleanup"

// pickedWorktrees are the worktrees that worktree.cleanup's --worktree picks, in the order given: a
// path is a line each, as the repeated flag sends them.
func pickedWorktrees(a Args) []string {
	var out []string
	for p := range strings.SplitSeq(a.Path("worktree"), "\n") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// picksGo refuses a picked worktree that the cleanup would not remove (dry, its dry run).
func picksGo(dry *v1.CleanupWorktreesResponse, picked []string) error {
	for _, p := range picked {
		if !slices.ContainsFunc(dry.GetRemoved(), func(r *v1.RemovedWorktree) bool { return r.GetWorktree().GetPath() == p }) {
			return InvalidArg("worktree", "%s is not one that the cleanup removes now: worktree.list says why it stays, and worktree.delete removes it", p)
		}
	}
	return nil
}

// onlyPicked is the dry run res with only the picked worktrees, all of them without picks.
func onlyPicked(res *v1.CleanupWorktreesResponse, picked []string) *v1.CleanupWorktreesResponse {
	if len(picked) == 0 {
		return res
	}
	out := &v1.CleanupWorktreesResponse{ProjectId: res.GetProjectId()}
	for _, r := range res.GetRemoved() {
		if slices.Contains(picked, r.GetWorktree().GetPath()) {
			out.Removed = append(out.Removed, r)
		}
	}
	return out
}

// fetchTarget returns the main worktree of the repository with id and whether it has
// an origin remote (the base the cleanup rule compares with is origin/<default>).
func fetchTarget(ctx context.Context, b ProjectLister, id string) (main string, hasOrigin bool, err error) {
	res, err := b.List(ctx)
	if err != nil {
		return "", false, err
	}
	for _, r := range res {
		if r.GetId() != id {
			continue
		}
		main = r.GetPath()
		for _, w := range r.GetWorktrees() {
			if w.GetIsMain() {
				main = w.GetPath()
			}
		}
		return main, slices.Contains(r.GetRemotes(), "origin"), nil
	}
	return "", false, connect.NewError(connect.CodeNotFound, fmt.Errorf("project %q is not registered", id))
}

// worktreeLabel names a worktree in messages: its branch, else its directory.
func worktreeLabel(w *v1.Worktree) string {
	if b := w.GetBranch(); b != "" {
		return b
	}
	return filepath.Base(w.GetPath())
}

// cleanupKindLabel is a removed worktree's why in a few words ("merged",
// "squash-merged", "no commits"), its reason for another rule.
func cleanupKindLabel(r *v1.RemovedWorktree) string {
	switch r.GetKind() {
	case v1.CleanupKind_CLEANUP_KIND_MERGED:
		return "merged"
	case v1.CleanupKind_CLEANUP_KIND_SQUASH_MERGED:
		return "squash-merged"
	case v1.CleanupKind_CLEANUP_KIND_NO_COMMITS:
		return "no commits"
	}
	return r.GetReason()
}

// cleanupBase is the branch the removed worktrees' work is in ("origin/main"), from the
// first one's status, or "the default branch".
func cleanupBase(rm []*v1.RemovedWorktree) string {
	for _, r := range rm {
		if b := r.GetWorktree().GetStatus().GetBaseRef(); b != "" {
			return b
		}
	}
	return "the default branch"
}

// cleanupPrompt is the confirm prompt from a dry run: the worktrees that would be
// removed, each with a short why ("Remove 2 merged worktrees? …\n- cf/a (merged)"). ""
// (the static prompt) when the dry run named nothing.
func cleanupPrompt(res *v1.CleanupWorktreesResponse) string {
	rm := res.GetRemoved()
	if len(rm) == 0 {
		return ""
	}
	base := cleanupBase(rm)
	if len(rm) == 1 {
		return fmt.Sprintf("Remove the merged worktree %s? Its work is already in %s. The branch is kept.", worktreeLabel(rm[0].GetWorktree()), base)
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Remove %d merged worktrees? Their work is already in %s. Branches are kept.", len(rm), base)
	for _, r := range rm {
		fmt.Fprintf(&b, "\n- %s (%s)", worktreeLabel(r.GetWorktree()), cleanupKindLabel(r))
	}
	return b.String()
}

// nothingToClean is the answer of a cleanup of the project that removed nothing.
func nothingToClean(project string) Result {
	res := &v1.CleanupWorktreesResponse{ProjectId: project}
	return Result{Message: cleanupMessage(res), JSON: worktreeCleanupOf(res)}
}

// cleanupMessage says what a cleanup removed: "Removed 2 worktrees: cf/a, cf/b", or
// "No merged worktrees to remove"; and what an undo keeps for a while: "; cf/c is kept until
// 3:27 PM, so the archive can be undone".
func cleanupMessage(res *v1.CleanupWorktreesResponse) string {
	msg := "No merged worktrees to remove"
	if rm := res.GetRemoved(); len(rm) > 0 {
		names := make([]string, len(rm))
		for i, r := range rm {
			names[i] = worktreeLabel(r.GetWorktree())
		}
		msg = "Removed " + plural(len(rm), "worktree") + ": " + strings.Join(names, ", ")
	}
	for _, k := range res.GetKept() {
		msg += "; " + worktreeLabel(k.GetWorktree()) + " is " + k.GetReason()
	}
	return msg
}
