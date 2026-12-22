package command

import (
	"context"
	"fmt"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// stateCommands are the pull request panel's direct state changes
// (docs/notes/pr-daemon-actions.md): pr.ready and pr.draft (GhService.SetPullRequestDraft),
// pr.auto-merge (GhService.SetPullRequestAutoMerge), pr.checkbox
// (commands_pr_checkbox.go), and pr.close and pr.reopen (commands_pr_close.go). The
// daemon refuses what the pull request's state rules out (not open, already so,
// auto-merge or the method disallowed) and relays GitHub's refusals; these only shape
// the request.
func stateCommands(b GhBackend, slug, number ArgSpec) []Command {
	return []Command{
		draftCommand(b, slug, number, false),
		draftCommand(b, slug, number, true),
		autoMergeCommand(b, slug, number),
		checkboxCommand(b, slug, number),
		closeCommand(b, slug, number, true),
		closeCommand(b, slug, number, false),
	}
}

// draftCommand is pr.ready (draft false) or pr.draft (draft true).
func draftCommand(b GhBackend, slug, number ArgSpec, draft bool) Command {
	c := Command{
		Name:        "pr.ready",
		NoPalette:   true,
		Title:       "Mark Pull Request Ready for Review",
		Description: "Mark a draft pull request ready for review (GitHub's Ready for review button).",
		Category:    "Pull Request",
		JSON:        NoJSON,
		Args:        []ArgSpec{slug, number},
	}
	if draft {
		c.Name, c.Title = "pr.draft", "Convert Pull Request to Draft"
		c.Description = "Convert an open pull request to a draft; reviewers are not asked again until it is marked ready."
	}
	c.Run = func(ctx context.Context, _ Context, a Args) (Result, error) {
		if err := checkPullRequestArgs(a); err != nil {
			return Result{}, err
		}
		res, err := b.SetPullRequestDraft(ctx, connect.NewRequest(&v1.SetPullRequestDraftRequest{
			RepoSlug: a.String("repo"), Number: int32(a.Int("number")), Draft: draft,
		}))
		if err != nil {
			return Result{}, err
		}
		return Result{Message: res.Msg.GetMessage()}, nil
	}
	return c
}

// autoMergeCommand is pr.auto-merge: --method turns GitHub's auto-merge on (confirmed:
// GitHub merges by itself once the requirements pass), --on=false turns it off.
func autoMergeCommand(b GhBackend, slug, number ArgSpec) Command {
	return Command{
		Name:        "pr.auto-merge",
		NoPalette:   true,
		Title:       "Auto-merge Pull Request",
		Description: "Turn on GitHub's auto-merge for an open pull request (--method: it merges by itself once its required checks and reviews pass; the repository must allow auto-merge), or turn it off (--on=false).",
		Category:    "Pull Request",
		JSON:        NoJSON,
		Args: []ArgSpec{slug, number,
			{Name: "method", Type: Enum, Enum: []string{"merge", "squash", "rebase"}, Description: "How GitHub merges it once the requirements pass: a merge commit, squash, or rebase (required to turn it on)"},
			{Name: "on", Type: Bool, Description: "Turn it on (default) or off (false)"},
			{Name: "head-sha", Type: String, Description: "Turn it on only if the head is still this commit (full SHA): refused when the pull request changed since you looked"},
		},
		Confirm:      "Turn on auto-merge for #{number} in {repo} with {method}?",
		ConfirmLabel: "Turn on",
		// A merge to come, asked like pr.merge: calmly.
		ConfirmTone: ConfirmToneSuccess,
		// Only a request Run would send asks: a bad one is refused without a question.
		ConfirmIf: func(_ context.Context, uctx Context, a Args) bool {
			_, ok := mergeMethods[a.String("method")]
			return ok && !turnedOff(a, "on") && checkPullRequestArgs(a) == nil && checkHeadSHA(uctx, a) == nil
		},
		DynamicConfirm: func(_ context.Context, _ Context, a Args) string {
			words, ok := mergeMethodWords[a.String("method")]
			if !ok || checkPullRequestArgs(a) != nil {
				return ""
			}
			return fmt.Sprintf("Turn on auto-merge for #%d in %s? GitHub merges it with %s once its required checks and reviews pass.",
				a.Int("number"), a.String("repo"), words)
		},
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			if err := checkPullRequestArgs(a); err != nil {
				return Result{}, err
			}
			req := &v1.SetPullRequestAutoMergeRequest{RepoSlug: a.String("repo"), Number: int32(a.Int("number"))}
			switch m := a.String("method"); {
			case turnedOff(a, "on") && (m != "" || strings.TrimSpace(a.String("head-sha")) != ""):
				return Result{}, InvalidArg("on", "--on=false takes no --method or --head-sha")
			case turnedOff(a, "on"):
			case m == "":
				return Result{}, InvalidArg("method", "method is required to turn auto-merge on (merge, squash, or rebase), or --on=false to turn it off")
			default:
				method, ok := mergeMethods[m]
				if !ok {
					return Result{}, InvalidArg("method", "method must be merge, squash, or rebase")
				}
				if err := checkHeadSHA(uctx, a); err != nil {
					return Result{}, err
				}
				req.Enabled, req.Method, req.ExpectedHeadSha = true, method, a.String("head-sha")
			}
			res, err := b.SetPullRequestAutoMerge(ctx, connect.NewRequest(req))
			if err != nil {
				return Result{}, err
			}
			return Result{Message: res.Msg.GetMessage()}, nil
		},
	}
}

// turnedOff reports that the flag name, which a verb takes as true when it is left out, was
// given as false.
func turnedOff(a Args, name string) bool { return a.Given(name) && !a.Bool(name) }

// checkHeadSHA refuses a --head-sha that is not a full commit SHA, as the daemon does
// (gh.IsCommitSHA), so a request it would refuse is neither confirmed nor sent. A page has to
// give one. Its user saw one commit, and the head may be another by now. A page that looks for
// the commit where it no longer is would otherwise merge or approve one that nobody saw.
func checkHeadSHA(uctx Context, a Args) error {
	switch sha := a.String("head-sha"); {
	case sha == "" && uctx.Origin == OriginPage:
		return InvalidArg("head-sha", "a page has to say which commit the user saw: head-sha is the commit.sha of pr.detail, whose checks the page shows")
	case sha != "" && !gh.IsCommitSHA(sha):
		return InvalidArg("head-sha", "head-sha must be a full commit SHA")
	}
	return nil
}
