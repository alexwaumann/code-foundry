package command

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// git.branch.delete: once a worktree is removed, --delete-branch has nothing to
// point at; an orchestrator told to discard a child's work then deleted its branch,
// and origin's, with raw git.

// branchDeleteCommand is git.branch.delete.
func branchDeleteCommand(r *Registry, b ProjectBackend, notGit NotGitFunc) Command {
	return Command{
		Name: "git.branch.delete",
		Page: &PageAction{
			Changes: []string{"diff.file", "diff.get", "git.branch.list"},
			// Origin's branch is fetched, the pull requests on it are moved, and it is deleted there.
			Takes: 5 * time.Minute,
		},
		JSON:      reflect.TypeFor[pageapi.DeletedBranch](),
		NoPalette: true,
		Title:     "Delete Branch",
		Description: "Delete a branch no worktree has checked out (its worktree removed); remote: origin's too. " +
			"Without force the branch, and origin's copy, must be merged into the default branch (or landed there " +
			"squash- or rebase-merged); otherwise nothing is deleted and the error counts the unmerged commits. " +
			"Open pull requests based on origin's branch move to the default branch first; if one cannot, nothing is " +
			"deleted. With force GitHub closes them.",
		// Under Project in the palette, where it was before 1.0.0.
		Category: "Project",
		Args: []ArgSpec{
			{Name: "branch", Type: String, Required: true, Positional: true, Description: "Branch name"},
			{Name: "project", Type: String, Required: true, Context: ContextProject, ID: ProjectID, Description: ProjectRefHelp},
			{Name: "force", Type: Bool, Description: "Delete it even when not merged (its commits are lost, on origin too with --remote)"},
			{Name: "remote", Type: Bool, Description: "Also delete the branch on origin"},
		},
		When:           func(c Context) bool { return hasProject(c) && !notGit(c) },
		WhyUnavailable: notGit.whyNotGit,
		Confirm:        "Delete “{branch}”?",
		ConfirmDetail:  "Its commits that are on no other branch are lost.",
		ConfirmLabel:   "Delete branch",
		// Without force only a merged branch goes, whose commits are on the default branch: nothing
		// is lost, so nothing is asked, and an unmerged one is refused. A forced delete asks when it
		// loses commits, or may (the count took too long), and always on origin, where GitHub closes
		// the open pull requests based on it.
		ConfirmIf: func(ctx context.Context, _ Context, a Args) bool {
			if !a.Bool("force") {
				return false
			}
			if a.Bool("remote") {
				return true
			}
			n, ok := lostCommits(ctx, b, a.String("project"), a.String("branch"), false)
			return !ok || n > 0
		},
		// The count is read before the question goes: the dialog opens with its words and does not
		// grow. One that takes long is left out (lostWait).
		DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
			branch, remote := a.String("branch"), a.Bool("remote")
			q, lost := "Delete "+quoted(branch)+"?", "Its commits that are on no other branch are lost"
			if remote {
				q = "Delete " + quoted(branch) + " here and on origin?"
			}
			if n, ok := lostCommits(ctx, b, a.String("project"), branch, remote); ok {
				switch n {
				case 0:
					lost = "Its commits are all on other branches too"
				case 1:
					lost = "1 commit is on no other branch and is lost"
				default:
					lost = fmt.Sprintf("%d commits are on no other branch and are lost", n)
				}
			}
			if remote {
				return q, lost + ", and open pull requests based on it are closed."
			}
			return q, lost + "."
		},
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			id, err := resolveProjectRef(ctx, b, a.String("project"))
			if err != nil {
				return Result{}, err
			}
			branch := a.String("branch")
			res, err := b.DeleteBranch(ctx, DeleteBranchParams{
				ProjectID: id, Branch: branch, Force: a.Bool("force"), Remote: a.Bool("remote"),
			})
			if err != nil {
				return Result{}, err
			}
			var where []string
			if res.LocalDeleted {
				where = append(where, "locally")
			}
			if res.RemoteDeleted {
				where = append(where, "on origin")
			}
			msg := "deleted branch " + branch + " " + strings.Join(where, " and ")
			if a.Bool("remote") && !res.RemoteDeleted {
				msg += " (origin did not have it)"
			}
			if moved := res.MovedPullRequests; len(moved) > 0 {
				msg += "; moved " + pullRequestNumbers(moved) + " to " + res.MovedTo
			}
			if closed := res.ClosedPullRequests; len(closed) > 0 {
				msg += "; GitHub closes " + pullRequestNumbers(closed) + ", based on it"
			}
			if back := restoreCall(branch, id, res.LocalCommit, res.RemoteCommit); back != "" {
				msg += "; " + back + " makes it again"
			}
			return Result{Message: msg, JSON: pageapi.DeletedBranch{
				Branch: branch, Local: res.LocalDeleted, Remote: res.RemoteDeleted, Commit: res.LocalCommit, OriginCommit: res.RemoteCommit,
			}}, nil
		},
	}
}

// lostWait bounds the count of the commits a forced delete loses: past it the question goes
// without the count, rather than keep the caller waiting for git.
const lostWait = 500 * time.Millisecond

// lostCommits is how many commits deleting branch loses (Project.LostCommits), and whether it was
// read within lostWait.
func lostCommits(ctx context.Context, b ProjectBackend, project, branch string, remote bool) (int, bool) {
	ctx, cancel := context.WithTimeout(ctx, lostWait)
	defer cancel()
	id, err := resolveProjectRef(ctx, b, project)
	if err != nil {
		return 0, false
	}
	n, err := b.LostCommits(ctx, id, branch, remote)
	return n, err == nil
}

// restoreCall is the git.branch.restore call that makes a deleted branch again, "" when no
// commit of it is known.
func restoreCall(branch, project, commit, originCommit string) string {
	if commit == "" && originCommit == "" {
		return ""
	}
	call := "git.branch.restore " + branch + " --project " + project
	if commit != "" {
		call += " --commit " + commit
	}
	if originCommit != "" {
		call += " --origin-commit " + originCommit
	}
	return call
}

// branchRestoreCommand is git.branch.restore, the way back from git.branch.delete.
func branchRestoreCommand(b ProjectBackend, notGit NotGitFunc) Command {
	return Command{
		Name: "git.branch.restore",
		Page: &PageAction{
			Changes: []string{"diff.file", "diff.get", "git.branch.list"},
			// Origin is asked whether it has the branch, and it is pushed there.
			Takes: 5 * time.Minute,
		},
		JSON:      reflect.TypeFor[pageapi.RestoredBranch](),
		NoPalette: true,
		Title:     "Restore Branch",
		Description: "Make a deleted branch again at the commits git.branch.delete's result gives: commit for the branch here, " +
			"origin-commit for origin's. When a branch of that name exists again, here or on origin, nothing changes and the " +
			"error says so. The open pull requests that the delete moved to the default branch stay there.",
		Category: "Project",
		Args: []ArgSpec{
			{Name: "branch", Type: String, Required: true, Positional: true, Description: "Branch name"},
			{Name: "project", Type: String, Required: true, Context: ContextProject, ID: ProjectID, Description: ProjectRefHelp},
			{Name: "commit", Type: String, Description: "The commit to make the branch again at here (git.branch.delete's commit)"},
			{Name: "origin-commit", Type: String, Description: "The commit to make origin's branch again at (git.branch.delete's originCommit)"},
		},
		When:           func(c Context) bool { return hasProject(c) && !notGit(c) },
		WhyUnavailable: notGit.whyNotGit,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			commit, originCommit := a.String("commit"), a.String("origin-commit")
			if commit == "" && originCommit == "" {
				return Result{}, InvalidArg("commit", "give commit, origin-commit or both: the commits git.branch.delete's result names")
			}
			id, err := resolveProjectRef(ctx, b, a.String("project"))
			if err != nil {
				return Result{}, err
			}
			branch := a.String("branch")
			res, err := b.RestoreBranch(ctx, RestoreBranchParams{ProjectID: id, Branch: branch, Commit: commit, OriginCommit: originCommit})
			if err != nil {
				return Result{}, err
			}
			var where []string
			if res.Local {
				where = append(where, "here at "+commit)
			}
			if res.Remote {
				where = append(where, "on origin at "+originCommit)
			}
			return Result{
				Message: "made branch " + branch + " again " + strings.Join(where, " and "),
				JSON:    pageapi.RestoredBranch{Branch: branch, Local: res.Local, Remote: res.Remote},
			}, nil
		},
	}
}

// pullRequestNumbers is "#2, #5".
func pullRequestNumbers(numbers []int32) string {
	out := make([]string, len(numbers))
	for i, n := range numbers {
		out[i] = fmt.Sprintf("#%d", n)
	}
	return strings.Join(out, ", ")
}
