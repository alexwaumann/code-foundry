package command

import (
	"cmp"
	"context"
	"fmt"
	"reflect"
	"strconv"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ViewPullRequestGoto is the ShowView name of pr.goto: the palette's Go to Pull Request
// page, an action on per-window GUI state like ViewThreadGoto. Every window opens it over
// whatever it shows.
const ViewPullRequestGoto = "pr.goto"

// prGotoCommand is pr.goto. The GUI presents it in the window (keys/bindings.ts): a quick
// switcher over every pull request the app knows, in every repository, whose Enter opens
// the pull request in its tab as a row of the Pull Requests page does. It has no chord: the
// palette lists it, and typing a number in the palette opens it too. The CLI's reaches every
// window through ShowView. Left out of the agents' index (NoIndex): agents read pull
// requests with the pr.* verbs and gh.
func (d ViewDeps) prGotoCommand() Command {
	return Command{
		Name:        "pr.goto",
		Page:        &PageAction{AfterClick: true},
		JSON:        reflect.TypeFor[pageapi.PullRequestGotoResult](),
		Dialog:      d.pullRequestPicker(),
		Title:       "Go to Pull Request",
		Description: "Jump to a pull request by number or title: every pull request the app knows, in every repository, open ones first. With --pick it opens nothing: the user picks one in the app, and it answers with that pull request.",
		Category:    "View",
		NoIndex:     true,
		Run: func(_ context.Context, uctx Context, _ Args) (Result, error) {
			out := EmitTo(d.Emitter, showViewIntent(ViewPullRequestGoto, nil)).CLIResult(uctx)
			out.JSON = pageapi.PullRequestGotoResult{Windows: out.JSON.(pageapi.ShownInWindows).Windows}
			return out, nil
		},
	}
}

// pullRequestPicker is pr.goto's picker: Go to Pull Request, where Enter picks the pull request
// for the caller (pick) and opens nothing. The window names it as owner/name#number, and the
// answer takes its repository and title from the daemon's own record of it.
func (d ViewDeps) pullRequestPicker() *AppDialog {
	return &AppDialog{
		View: ViewPullRequestGoto, Name: "the Go to Pull Request picker", Guarded: true, Pick: true,
		Params: func(context.Context, Context, Args) (map[string]string, error) {
			return map[string]string{"pick": "true"}, nil
		},
		Resolve: func(ctx context.Context, _ map[string]string, value string) (Result, error) {
			slug, num, _ := strings.Cut(value, "#")
			n, err := strconv.Atoi(num)
			if _, bad := gh.NormalizeSlug(slug); bad != nil || err != nil || n <= 0 {
				return Result{}, InvalidArg("value", "the Go to Pull Request picker answers with owner/name#number")
			}
			picked := pageapi.PickedPullRequest{Repo: slug, Number: n}
			// The user did pick: a record that cannot be read (GitHub out of reach, and the daemon
			// has none yet) leaves the title empty, as PickedPullRequest.Title says, and fails nothing.
			if d.PullRequestRecords != nil {
				if pr, err := d.PullRequestRecords.PullRequestSummary(ctx, slug, n); err == nil {
					picked.Repo, picked.Title = cmp.Or(pr.GetRepoSlug(), slug), pr.GetTitle()
				}
			}
			return Result{Message: fmt.Sprintf("the user picked %s#%d", picked.Repo, n), JSON: pageapi.PullRequestGotoResult{PullRequest: &picked}}, nil
		},
	}
}

// PullRequestRecords is the daemon's record of a pull request as the lists show it, which asks
// GitHub only when it has none (internal/api's Gh).
type PullRequestRecords interface {
	PullRequestSummary(ctx context.Context, slug string, number int) (*v1.PullRequest, error)
}
