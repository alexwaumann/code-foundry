package command

import (
	"context"
	"fmt"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// closeCommand is pr.close: --closed (the default) closes, confirmed by another caller than the
// user and naming the pull request; --closed=false opens it again, without a question, as GitHub's button does. The daemon
// refuses closing what is not open, reopening what is open or merged, and a viewer GitHub does
// not let do it; this only shapes the request.
func closeCommand(b GhBackend, slug, number ArgSpec) Command {
	return Command{
		Name:        "pr.close",
		NoPalette:   true,
		Title:       "Close Pull Request",
		Description: "Close an open pull request without merging it (GitHub's Close pull request button), or open a closed one that was not merged again (--closed=false).",
		Category:    "Pull Request",
		JSON:        NoJSON,
		Args: []ArgSpec{slug, number,
			{Name: "closed", Type: Bool, Default: "true", Description: "Close it (default), or open it again (false)"},
		},
		// The row names the call, so that what the app says of it, a failure's toast for one, keeps
		// the title it had as a command of its own. A key gives no number, so none runs it.
		Rows:         []Row{{Args: map[string]string{"closed": "false"}, Title: "Reopen Pull Request", NoPalette: true, NoKeybinding: true}},
		Confirm:      "Close #{number} in {repo} without merging it?",
		ConfirmLabel: "Close pull request",
		// Only another caller's closing asks: the user's own is reopened from the app's message.
		// A request Run would refuse for its args is refused without a question.
		ConfirmIf: othersAsked(func(_ context.Context, _ Context, a Args) bool {
			return a.Bool("closed") && checkPullRequestArgs(a) == nil
		}),
		DynamicConfirm: func(ctx context.Context, _ Context, a Args) (string, string) { return closeConfirm(ctx, b, a), "" },
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			if err := checkPullRequestArgs(a); err != nil {
				return Result{}, err
			}
			res, err := b.SetPullRequestClosed(ctx, a.String("repo"), a.Int("number"), a.Bool("closed"))
			if err != nil {
				return Result{}, err
			}
			return Result{Message: res.Message}, nil
		},
	}
}

// closeConfirm is "Close #N “<title>” in <owner/name> without merging it? It can be
// reopened later.", the title read from the daemon's cached detail (it only names the
// pull request; the daemon checks the state when it runs). Empty (the static Confirm
// instead) when the args are bad or the detail cannot be read.
func closeConfirm(ctx context.Context, b GhBackend, a Args) string {
	if checkPullRequestArgs(a) != nil {
		return ""
	}
	n := a.Int("number")
	res, err := b.GetPullRequestDetail(ctx, connect.NewRequest(&v1.GetPullRequestDetailRequest{
		RepoSlug: a.String("repo"), Number: int32(n),
	}))
	if err != nil {
		return ""
	}
	what := fmt.Sprintf("#%d", n)
	if t := strings.TrimSpace(res.Msg.GetDetail().GetPullRequest().GetTitle()); t != "" {
		what += " “" + truncateRunes(t, mergeTitleMax) + "”"
	}
	return fmt.Sprintf("Close %s in %s without merging it? It can be reopened later.", what, a.String("repo"))
}
