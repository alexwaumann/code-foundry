package pageop

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The navigations from a pull request: to a tab of the app, or to a thread. Its page on GitHub
// is an address like any other, which url.open opens.

func init() {
	provide(func(Deps) plugin.Provider { return plugin.ToTab(pageapi.PROpen, prOpen{}) })
	provide(func(d Deps) plugin.Provider { return plugin.ToThread(pageapi.ThreadPRLink, prLink{d.Threads}) })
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

func (prDiffShow) Normalize(a *prDiffShowArgs) error {
	if a.Path != "" && !gh.IsRepoPath(a.Path) {
		return errors.New("expected a repository-relative file path")
	}
	return normalizeTarget(&a.PullRequestTarget)
}

// Find leaves the path out for the diff at the file it shows already (internal/layout).
func (prDiffShow) Find(_ context.Context, a prDiffShowArgs) (*layout.Tab, error) {
	tb := prTab("prdiff", "Diff ", a.PullRequestTarget)
	if a.Path != "" {
		tb.Params["path"], tb.Params[layout.SeqParam] = a.Path, openedNow()
		a.mark(tb.Params)
	}
	return tb, nil
}

// picked refuses a pick of false: what a page does not name, the user picks in the app.
func picked(pick *bool) error {
	if pick != nil && !*pick {
		return errors.New("from a page the user picks the thread: leave pick out, or give true")
	}
	return nil
}

// prLink links the pull request to the thread that the user picked in the page, or to one that
// they pick in the app's dialog. A page may name the thread here and not for pr.task: a link
// gives the thread no work, and a page can pin or rename a thread that it names already.
type prLink struct{ threads *Threads }

func (prLink) Normalize(a *pageapi.ThreadPRLinkArgs) error {
	if err := picked(a.Pick); err != nil {
		return err
	}
	switch {
	case a.Thread != "" && a.Pick != nil:
		return errors.New("give thread, which the user picked in the page, or pick, for the app's dialog: not both")
	// A command takes the end of a thread's id for the whole, which could be another thread.
	case a.Thread != "" && (len(a.Thread) < 3 || !strings.HasPrefix(a.Thread, "s-") || strings.ContainsAny(a.Thread, " ,\t\r\n")):
		return errors.New("expected a thread's whole id")
	}
	a.Pick = nil
	return normalizeTarget(&a.PullRequestTarget)
}

func (p prLink) Find(_ context.Context, a pageapi.ThreadPRLinkArgs) (plugin.ThreadWork, error) {
	// One that is not there is not-found, as at the command line: the command's own error
	// reaches a page as a failure.
	if a.Thread != "" && p.threads != nil {
		if _, err := p.threads.thread(a.Thread); err != nil {
			return plugin.ThreadWork{}, err
		}
	}
	return plugin.ThreadWork{Repo: a.Repo, Number: a.Number, Operation: "link", Thread: a.Thread}, nil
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
