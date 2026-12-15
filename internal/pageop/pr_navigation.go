package pageop

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The navigations from a pull request. What ends outside the app is found here and never given
// by the page: the page names a pull request, and the host knows its address and its branch.

func init() {
	provide(func(Deps) plugin.Provider { return plugin.ToTab(pageapi.PRShow, prShow{}) })
	provide(func(Deps) plugin.Provider { return plugin.ToTab(pageapi.PRDiffShow, prDiffShow{}) })
	provide(func(Deps) plugin.Provider { return plugin.InWindow(pageapi.PRGithubOpen, prAddress{}) })
	provide(func(Deps) plugin.Provider { return plugin.InWindow(pageapi.PRLinkCopy, prAddress{copy: true}) })
	provide(func(d Deps) plugin.Provider { return plugin.InWindow(pageapi.PRSearchOpen, prSearchOpen{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.InWindow(pageapi.PRBranchCopy, prBranchCopy{d}) })
	provide(func(Deps) plugin.Provider { return plugin.ToThread(pageapi.PRThreadLink, prThread("link")) })
	provide(func(Deps) plugin.Provider { return plugin.ToThread(pageapi.PRThreadAsk, prThread("ask")) })
	provide(func(Deps) plugin.Provider { return plugin.ToThread(pageapi.PRThreadExplain, prThread("explain")) })
	provide(func(Deps) plugin.Provider { return plugin.ToThread(pageapi.PRThreadFix, prThread("fix")) })
	provide(func(Deps) plugin.Provider { return plugin.ToThread(pageapi.PRThreadTask, prThreadTask{}) })
}

func prTab(kind, title string, t pageapi.PullRequestTarget) *layout.Tab {
	n := strconv.Itoa(int(t.Number))
	return &layout.Tab{Kind: kind, Title: title + "#" + n, Params: map[string]string{"slug": t.Repo, "number": n}}
}

type prShow struct{}

func (prShow) Normalize(a *pageapi.PullRequestTarget) error { return normalizeTarget(a) }

func (prShow) Find(_ context.Context, a pageapi.PullRequestTarget) (*layout.Tab, error) {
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

// prAddress is the pull request's page on GitHub, to open or to copy.
type prAddress struct{ copy bool }

func (prAddress) Normalize(a *pageapi.PullRequestTarget) error { return normalizeTarget(a) }

func (p prAddress) Find(_ context.Context, a pageapi.PullRequestTarget) (plugin.Handover, error) {
	address := fmt.Sprintf("https://github.com/%s/pull/%d", a.Repo, a.Number)
	if p.copy {
		return plugin.Handover{Copy: address}, nil
	}
	return plugin.Handover{OpenURL: address}, nil
}

// prSearchOpen is one of the dashboard's two searches, as the dashboard has it now.
type prSearchOpen struct{ Deps }

func (prSearchOpen) Normalize(*pageapi.PRSearchOpenArgs) error { return nil }

func (p prSearchOpen) Find(ctx context.Context, a pageapi.PRSearchOpenArgs) (plugin.Handover, error) {
	d, err := answer(p.Gh.GetDashboard(ctx, connect.NewRequest(&v1.GetDashboardRequest{})))
	if err != nil {
		return plugin.Handover{}, err
	}
	search := d.GetProjectOpen()
	if a.Kind == "merged" {
		search = d.GetProjectMerged()
	}
	if d.GetDashboardsDisabled() || !strings.HasPrefix(search.GetSearchUrl(), "https://github.com/search?") {
		return plugin.Handover{}, pageapi.Errorf(pageapi.Unavailable, "project search unavailable")
	}
	return plugin.Handover{OpenURL: search.GetSearchUrl()}, nil
}

// prBranchCopy is the head branch's name, if the head is still the commit the page shows.
type prBranchCopy struct{ Deps }

func (prBranchCopy) Normalize(a *pageapi.PullRequestRevision) error { return normalizeRevision(a) }

func (p prBranchCopy) Find(ctx context.Context, a pageapi.PullRequestRevision) (plugin.Handover, error) {
	d, err := p.currentDetail(ctx, a.PullRequestTarget)
	if err != nil {
		return plugin.Handover{}, err
	}
	pr := d.GetPullRequest()
	if !strings.EqualFold(pr.GetHeadSha(), a.HeadSHA) || pr.GetHeadRef() == "" || strings.ContainsFunc(pr.GetHeadRef(), unicode.IsControl) {
		return plugin.Handover{}, pageapi.Errorf(pageapi.Changed, "branch unavailable or head changed, refresh the pull request")
	}
	return plugin.Handover{Copy: pr.GetHeadRef()}, nil
}

// prThread hands the pull request to a thread, for what the word says.
type prThread string

func (prThread) Normalize(a *pageapi.PullRequestTarget) error { return normalizeTarget(a) }

func (p prThread) Find(_ context.Context, a pageapi.PullRequestTarget) (plugin.ThreadWork, error) {
	return plugin.ThreadWork{Repo: a.Repo, Number: a.Number, Operation: string(p)}, nil
}

type prThreadTask struct{}

func (prThreadTask) Normalize(a *pageapi.PRThreadTaskArgs) error {
	return normalizeTarget(&a.PullRequestTarget)
}

func (prThreadTask) Find(_ context.Context, a pageapi.PRThreadTaskArgs) (plugin.ThreadWork, error) {
	return plugin.ThreadWork{Repo: a.Repo, Number: a.Number, Operation: "task", Task: string(a.Kind)}, nil
}
