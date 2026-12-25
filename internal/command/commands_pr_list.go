package command

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"strings"
	"text/tabwriter"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// RegisterPullRequestList registers pr.list, which prints what the read of its name gives: the
// pull requests the app knows, from the GitHub poll.
func RegisterPullRequestList(r *Registry) error {
	return r.Register(Command{
		Name:      "pr.list",
		NoPalette: true,
		ReadOnly:  true,
		Title:     "List Pull Requests",
		Description: "List the pull requests the app knows: the user's own, those that ask them for a review, those they reviewed and " +
			"those merged in the last 7 days (--relation for one of these lists, or project for those of the user's projects), or " +
			"those of one branch (--repo with --branch). From the app's copy, which the GitHub poll keeps current; --fresh polls now.",
		Category:     "Pull Request",
		NoKeybinding: true,
		Args: []ArgSpec{
			{Name: "query", Type: String, Positional: true, Rest: true, Description: "Only those whose title has each of these words, or whose number this is"},
			{Name: "repo", Type: String, Description: `Only this GitHub repository's, "owner/name"`},
			{Name: "branch", Type: String, Description: "With --repo: only those whose head is this branch"},
			{Name: "relation", Type: Enum, Enum: pageapi.PRRelation("").Values(), Description: "One list of the user's, or project: those of the user's projects that none of the others has"},
			{Name: "state", Type: Enum, Enum: pageapi.PullRequestState("").Values(), Description: "Only those in this state"},
			{Name: "fresh", Type: Bool, Description: "Poll GitHub now rather than give the app's copy"},
			{Name: "limit", Type: Int, Description: "At most this many"},
		},
		JSON: reflect.TypeFor[pageapi.PullRequestList](),
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			if a.Has("limit") && a.Int("limit") < 1 {
				return Result{}, InvalidArg("limit", "want 1 or more, got %d", a.Int("limit"))
			}
			out, err := readOnce[pageapi.PullRequestList](ctx, r, c, "pr.list", a, nil)
			if err != nil {
				return Result{}, err
			}
			return Result{Message: formatPullRequestList(out), JSON: out}, nil
		},
	})
}

// needsText is what a pull request needs of the user, as the daemon says it: "needs review
// (team), conflicts", or "" for nothing.
func needsText(needs []pageapi.PullRequestNeed) string {
	words := make([]string, 0, len(needs))
	for _, n := range needs {
		w := string(n.Kind)
		switch {
		case n.Reason != "":
			w += " (" + strings.ReplaceAll(string(n.Reason), "-", " ") + ")"
		case n.PushedSince:
			w += " (pushed since)"
		}
		words = append(words, w)
	}
	if len(words) == 0 {
		return ""
	}
	return "needs " + strings.Join(words, ", ")
}

// formatPullRequestList is pr.list's table: one pull request to a line, with its state, its
// status and what it needs of the user.
func formatPullRequestList(l pageapi.PullRequestList) string {
	var sb strings.Builder
	switch {
	case !l.Authenticated && l.Error != "":
		fmt.Fprintf(&sb, "not signed in to GitHub: %s\n", l.Error)
	case l.Disabled:
		sb.WriteString("the user's lists are off (github.dashboards_enabled)\n")
	case l.Error != "":
		fmt.Fprintf(&sb, "the app's copy; the last poll failed: %s\n", l.Error)
	}
	if len(l.Items) == 0 {
		sb.WriteString("no pull requests")
		return sb.String()
	}
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	for _, p := range l.Items {
		state := string(p.State)
		if p.Draft && p.State == "open" {
			state = "draft"
		}
		author := ""
		if p.Author != nil {
			author = p.Author.Login
		}
		fmt.Fprintf(tw, "%s#%d\t%s\t%s\t%s\t%s\t%s\n", p.Repo, p.Number, state, cmp.Or(string(p.Status), "-"), cmp.Or(needsText(p.Needs), "-"), author, p.Title)
	}
	_ = tw.Flush()
	if l.More {
		fmt.Fprintf(&sb, "and more: %d in all", max(l.Total, int32(len(l.Items))))
	}
	return strings.TrimRight(sb.String(), "\n")
}
