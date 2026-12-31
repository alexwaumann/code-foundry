package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// mergeMethods maps pr.merge's method arg to GhService's enum, and mergeMethodWords
// says it the way the confirmation does ("with squash").
var (
	mergeMethods = map[string]v1.PullRequestMergeMethod{
		"merge":  v1.PullRequestMergeMethod_PULL_REQUEST_MERGE_METHOD_MERGE,
		"squash": v1.PullRequestMergeMethod_PULL_REQUEST_MERGE_METHOD_SQUASH,
		"rebase": v1.PullRequestMergeMethod_PULL_REQUEST_MERGE_METHOD_REBASE,
	}
	mergeMethodWords = map[string]string{"merge": "a merge commit", "squash": "squash", "rebase": "rebase"}
)

// mergeCommand is pr.merge, confirmed. The confirmation
// names the base branch, read from the daemon's cached detail. The head the user saw is
// required: the daemon merges that commit or nothing.
//
// The window offers it in the palette for the pull request in front of the user ("Merge #142
// “Fix the race”", Context.ActivePullRequest), where its presenter opens the app's merge
// dialog for it; that dialog runs it. Its auto, which only the window sets, is the dialog's
// Merge when ready: one action for both, so that whoever asked for a merge hears pr.merge's
// answer either way. pr.auto-merge is the public way to turn auto-merge on. With ask, a caller
// has that dialog ask the user (prMergeDialog).
func mergeCommand(b GhBackend, slug, number ArgSpec) Command {
	return Command{
		Name:         "pr.merge",
		Title:        "Merge Pull Request",
		DynamicTitle: inFrontTitle(b, "Merge"),
		CallWhen:     pullRequestInFront,
		Description:  "Merge an open pull request with a merge commit, squash, or rebase (GitHub's merge button); --delete-branch deletes its branch on GitHub afterwards (never local branches or worktrees).",
		Category:     "Pull Request",
		JSON:         reflect.TypeFor[*pageapi.MergeOutcome](),
		Dialog:       prMergeDialog,
		Args: []ArgSpec{slug, number,
			{Name: "method", Type: Enum, Enum: []string{"merge", "squash", "rebase"}, Required: true, Description: "How to merge: a merge commit, squash, or rebase"},
			{Name: "delete-branch", Type: Bool, Description: "Delete the head branch on GitHub (origin) after the merge; never a fork's, the default or the base branch, nor local branches or worktrees. Open pull requests based on it are moved to the merged one's base first; if one cannot be, the branch stays"},
			{Name: "head", Type: String, Required: true, Description: "Merge only if the head is still this commit (full SHA): refused when the pull request changed since you looked"},
			{Name: "auto", Type: Bool, Internal: ForWindow, Description: "Turn on GitHub's auto-merge with the method instead, and merge at once if GitHub says it can be merged now; no --delete-branch"},
		},
		Confirm:      "Merge #{number} in {repo} with {method}?",
		ConfirmLabel: "Merge",
		// A merge is the step the pull request was made for: asked calmly, not as a warning.
		ConfirmTone: ConfirmToneSuccess,
		// A commit that Run refuses, or none from a page, is refused without a question.
		ConfirmIf: func(_ context.Context, uctx Context, a Args) bool { return checkHeadSHA(uctx, a) == nil },
		DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) {
			if a.Bool("auto") {
				return autoMergeConfirm(a), ""
			}
			return mergeConfirm(ctx, b, a), ""
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			if err := checkPullRequestArgs(a); err != nil {
				return Result{}, err
			}
			if err := checkHeadSHA(uctx, a); err != nil {
				return Result{}, err
			}
			method, ok := mergeMethods[a.String("method")]
			if !ok {
				return Result{}, InvalidArg("method", "method must be merge, squash, or rebase")
			}
			n := a.Int("number")
			if a.Bool("auto") {
				if a.Bool("delete-branch") {
					return Result{}, InvalidArg("delete-branch", "auto-merge cannot delete the branch: the repository's own setting does")
				}
				res, err := b.SetPullRequestAutoMerge(ctx, SetPullRequestAutoMergeParams{
					RepoSlug: a.String("repo"), Number: n, Enabled: true, Method: method, ExpectedHeadSHA: a.String("head"),
				})
				// GitHub would merge it now, so it will not wait: merge it, as asked.
				if !errors.Is(err, gh.ErrMergeableNow) {
					if err != nil {
						return Result{}, err
					}
					return Result{Message: res.Message, JSON: &pageapi.MergeOutcome{AutoMerge: true}}, nil
				}
			}
			res, err := b.MergePullRequest(ctx, MergePullRequestParams{
				RepoSlug: a.String("repo"), Number: n, Method: method, DeleteBranch: a.Bool("delete-branch"),
				ExpectedHeadSHA: a.String("head"),
			})
			if err != nil {
				return Result{}, err
			}
			msg := res.Message
			if msg == "" {
				msg = fmt.Sprintf("Merged #%d", n)
				if sha := res.SHA; sha != "" {
					msg += fmt.Sprintf(" (%s)", sha[:min(7, len(sha))])
				}
			}
			return Result{Message: msg, JSON: &pageapi.MergeOutcome{Merged: res.Merged, BranchDeleted: res.BranchDeleted}}, nil
		},
	}
}

// pullRequestInFront is whether the window has a pull request in front of the user: the
// palette offers the merge and the review of it.
func pullRequestInFront(c Context) bool { return c.ActivePullRequest != "" }

// inFrontTitle is the palette row's title of verb for the pull request in front, "Merge
// #142 “Fix the race”", with its title when the daemon knows it; "" (the command's own
// title) for none.
func inFrontTitle(b GhBackend, verb string) func(Context) string {
	return func(c Context) string {
		repo, n, err := ParsePullRequestRef(c.ActivePullRequest)
		if err != nil {
			return ""
		}
		title := fmt.Sprintf("%s #%d", verb, n)
		if b == nil {
			return title
		}
		if t := strings.TrimSpace(b.PullRequestTitle(repo, n)); t != "" {
			title += " “" + truncateRunes(t, inFrontTitleMax) + "”"
		}
		return title
	}
}

// inFrontTitleMax is how much of a pull request's title its palette row quotes.
const inFrontTitleMax = 60

// autoMergeConfirm is pr.auto-merge's question, and pr.merge's with auto (which the window's
// dialog asks itself).
func autoMergeConfirm(a Args) string {
	words, ok := mergeMethodWords[a.String("method")]
	if !ok || checkPullRequestArgs(a) != nil {
		return ""
	}
	return fmt.Sprintf("Turn on auto-merge for #%d in %s? GitHub merges it with %s once its required checks and reviews pass.",
		a.Int("number"), a.String("repo"), words)
}

// mergeConfirm is "Merge #N “<title>” into <base> in <owner/name> with <method>?", plus
// the branch it deletes: the title and repository say which pull request when a page
// asks. The daemon refuses any head but --head, so the cached copy will do. Empty (the
// static Confirm instead) when the args are bad or the detail cannot be read.
func mergeConfirm(ctx context.Context, b GhBackend, a Args) string {
	words, ok := mergeMethodWords[a.String("method")]
	if !ok || checkPullRequestArgs(a) != nil {
		return ""
	}
	n := a.Int("number")
	res, err := b.GetPullRequestDetail(ctx, connect.NewRequest(&v1.GetPullRequestDetailRequest{
		RepoSlug: a.String("repo"), Number: int32(n),
	}))
	if err != nil {
		return ""
	}
	d := res.Msg.GetDetail()
	pr := d.GetPullRequest()
	if pr.GetBaseRef() == "" {
		return ""
	}
	what := fmt.Sprintf("#%d", n)
	if t := strings.TrimSpace(pr.GetTitle()); t != "" {
		what += " “" + truncateRunes(t, mergeTitleMax) + "”"
	}
	msg := fmt.Sprintf("Merge %s into %s in %s with %s?", what, pr.GetBaseRef(), a.String("repo"), words)
	if a.Bool("delete-branch") && deletableBranch(d) {
		msg += fmt.Sprintf(" Branch origin/%s is deleted afterwards.", pr.GetHeadRef())
	}
	return msg
}

// mergeTitleMax is how much of a pull request's title its merge confirmation quotes.
const mergeTitleMax = 80

// truncateRunes is s cut to max runes, with "…" when cut.
func truncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return strings.TrimSpace(string(r[:max-1])) + "…"
}

// deletableBranch reports whether a merge would delete d's head branch when asked: not
// a fork's, not the default branch (when known), not the base branch.
func deletableBranch(d *v1.PullRequestDetail) bool {
	pr := d.GetPullRequest()
	head := pr.GetHeadRef()
	return head != "" && !pr.GetIsCrossRepository() && head != d.GetDefaultBranch() && head != pr.GetBaseRef()
}
