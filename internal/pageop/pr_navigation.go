package pageop

import (
	"context"
	"errors"
	"strconv"

	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The navigations from a pull request: to a tab of the app, or to a thread. Its page on GitHub
// is an address like any other, which url.open opens.

func init() {
	provide(func(Deps) plugin.Provider { return plugin.ToTab(pageapi.PROpen, prOpen{}) })
	provide(func(Deps) plugin.Provider { return plugin.ToTab(pageapi.PRDiffShow, prDiffShow{}) })
	provide(func(Deps) plugin.Provider { return plugin.ToThread(pageapi.ThreadPRLink, prLink{}) })
	provide(func(Deps) plugin.Provider { return plugin.ToThread(pageapi.PRTask, prTask{}) })
}

func prTab(kind, title string, t pageapi.PullRequestTarget) *layout.Tab {
	n := strconv.Itoa(int(t.Number))
	return &layout.Tab{Kind: kind, Title: title + "#" + n, Params: map[string]string{"slug": t.Repo, "number": n}}
}

type prOpen struct{}

func (prOpen) Normalize(a *pageapi.PullRequestTarget) error { return normalizeTarget(a) }

func (prOpen) Find(_ context.Context, a pageapi.PullRequestTarget) (*layout.Tab, error) {
	return prTab("pullrequest", "", a), nil
}

type prDiffShow struct{}

func (prDiffShow) Normalize(a *pageapi.PRDiffShowArgs) error {
	if a.Path != "" && !gh.IsRepoPath(a.Path) {
		return errors.New("expected a repository-relative file path")
	}
	return normalizeTarget(&a.PullRequestTarget)
}

// Find leaves the path out for the diff at the file it shows already (internal/layout).
func (prDiffShow) Find(_ context.Context, a pageapi.PRDiffShowArgs) (*layout.Tab, error) {
	tb := prTab("prdiff", "Diff ", a.PullRequestTarget)
	if a.Path != "" {
		tb.Params["path"], tb.Params[layout.SeqParam] = a.Path, openedNow()
	}
	return tb, nil
}

// picked refuses a pick of false: a page cannot name the thread, the user picks it.
func picked(pick *bool) error {
	if pick != nil && !*pick {
		return errors.New("from a page the user picks the thread: leave pick out, or give true")
	}
	return nil
}

// prLink links the pull request to a thread that the user picks.
type prLink struct{}

func (prLink) Normalize(a *pageapi.ThreadPRLinkArgs) error {
	if err := picked(a.Pick); err != nil {
		return err
	}
	a.Pick = nil
	return normalizeTarget(&a.PullRequestTarget)
}

func (prLink) Find(_ context.Context, a pageapi.ThreadPRLinkArgs) (plugin.ThreadWork, error) {
	return plugin.ThreadWork{Repo: a.Repo, Number: a.Number, Operation: "link"}, nil
}

// prTask gives the pull request to a thread that the user picks, or to a new one, for what its
// kind says.
type prTask struct{}

func (prTask) Normalize(a *pageapi.PRTaskArgs) error {
	if err := picked(a.Pick); err != nil {
		return err
	}
	a.Pick = nil
	return normalizeTarget(&a.PullRequestTarget)
}

func (prTask) Find(_ context.Context, a pageapi.PRTaskArgs) (plugin.ThreadWork, error) {
	return plugin.ThreadWork{Repo: a.Repo, Number: a.Number, Operation: "task", Task: string(a.Kind)}, nil
}
