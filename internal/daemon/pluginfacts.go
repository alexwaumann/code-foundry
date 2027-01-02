package daemon

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

// pluginFacts answers the plugin store's predicate facts from the thread, project and gh
// stores (plugin.FactSource), so the plugin store imports none of them.
type pluginFacts struct {
	thread    *thread.Manager
	project   *project.Git
	workspace *workspace.Manager
	gh        gh.Service
}

var _ plugin.FactSource = pluginFacts{}

// Thread implements plugin.FactSource.
func (f pluginFacts) Thread(id string) (plugin.ThreadFacts, bool) {
	t, ok := f.thread.Snapshot().Thread(id)
	if !ok {
		return plugin.ThreadFacts{}, false
	}
	out := plugin.ThreadFacts{
		ID: t.ID, State: publicvalue.Of(v1.ThreadState(t.State)), Status: publicvalue.Of(v1.ThreadStatus(t.Status)), ProjectID: t.ProjectID, WorkspaceID: t.WorkspaceID,
		WorktreePath: t.WorktreePath, Branch: t.Branch, Archived: !t.ArchivedAt.IsZero(),
	}
	ps := f.project.Snapshot()
	if w, ok := ps.Worktree(t.ProjectID, t.WorktreePath); ok && w.Branch != "" {
		out.Branch = w.Branch
	}
	out.PullRequests = f.threadPullRequests(context.Background(), t, ps, out.Branch)
	return out, true
}

// threadPullRequests are a thread's pull requests, the one to show first: its branch's
// (an open one first, as the GUI's pull request surface picks), then the ones Claude
// linked, newest first.
func (f pluginFacts) threadPullRequests(ctx context.Context, t thread.Thread, ps *project.Snapshot, branch string) []plugin.PullRequestRef {
	var out []plugin.PullRequestRef
	add := func(r plugin.PullRequestRef) {
		if r.Slug == "" || r.Number <= 0 || slices.ContainsFunc(out, func(x plugin.PullRequestRef) bool {
			return strings.EqualFold(x.Slug, r.Slug) && x.Number == r.Number
		}) {
			return
		}
		out = append(out, r)
	}
	if p, ok := ps.Project(t.ProjectID); ok && p.GitHubSlug != "" && branch != "" && f.gh != nil {
		// Cached: BranchPullRequests never waits on GitHub (and keeps the branch polled).
		if b, err := f.gh.BranchPullRequests(ctx, p.GitHubSlug, branch); err == nil {
			prs := slices.Clone(b.PullRequests)
			slices.SortStableFunc(prs, func(a, b gh.PullRequest) int {
				ao, bo := a.State == gh.PullRequestOpen, b.State == gh.PullRequestOpen
				switch {
				case ao && !bo:
					return -1
				case bo && !ao:
					return 1
				}
				return 0
			})
			for _, pr := range prs {
				slug := pr.Repo
				if slug == "" {
					slug = p.GitHubSlug
				}
				add(plugin.PullRequestRef{Slug: slug, Number: pr.Number, URL: pr.URL})
			}
		}
	}
	for i := len(t.LinkedPullRequests) - 1; i >= 0; i-- {
		l := t.LinkedPullRequests[i]
		add(plugin.PullRequestRef{Slug: l.Slug, Number: l.Number, URL: l.URL})
	}
	return out
}

// threadPullRequestTargets is thread.Options.ThreadPullRequests: a thread's pull requests
// as pluginFacts finds them, as "owner/name#123" with the slug in lower case.
func threadPullRequestTargets(projects *project.Git, prs gh.Service) func(ctx context.Context, t thread.Thread) []string {
	return func(ctx context.Context, t thread.Thread) []string {
		f := pluginFacts{project: projects, gh: prs}
		ps := projects.Snapshot()
		branch := t.Branch
		if w, ok := ps.Worktree(t.ProjectID, t.WorktreePath); ok && w.Branch != "" {
			branch = w.Branch
		}
		var out []string
		for _, r := range f.threadPullRequests(ctx, t, ps, branch) {
			out = append(out, strings.ToLower(r.Slug)+"#"+strconv.Itoa(r.Number))
		}
		return out
	}
}

// Project implements plugin.FactSource.
func (f pluginFacts) Project(id string) (plugin.ProjectFacts, bool) {
	p, ok := f.project.Snapshot().Project(id)
	if !ok {
		return plugin.ProjectFacts{}, false
	}
	return plugin.ProjectFacts{ID: p.ID, Name: p.Name, Slug: p.GitHubSlug, Git: p.Git}, true
}

// Workspace implements plugin.FactSource.
func (f pluginFacts) Workspace(id string) (plugin.WorkspaceFacts, bool) {
	w, ok := f.workspace.Snapshot().Workspace(id)
	if !ok {
		return plugin.WorkspaceFacts{}, false
	}
	return plugin.WorkspaceFacts{ID: w.ID, Name: w.Name, Members: slices.Clone(w.Members)}, true
}

// Checkout implements plugin.FactSource. A file that is not there is placed by its nearest
// folder that is.
func (f pluginFacts) Checkout(path string) (projectID, worktreePath, file string) {
	return checkoutOf(f.project.Snapshot(), path)
}

func checkoutOf(s *project.Snapshot, path string) (projectID, worktreePath, file string) {
	real := path
	for dir := path; ; dir = filepath.Dir(dir) {
		if r, err := filepath.EvalSymlinks(dir); err == nil {
			real = filepath.Join(r, strings.TrimPrefix(path, dir))
			break
		}
		if dir == filepath.Dir(dir) {
			break
		}
	}
	p, w, ok := s.Containing(real)
	if !ok {
		// The volume may ignore case, and then the path may have another one.
		real = fsx.OnDiskPath(real)
		if p, w, ok = s.Containing(real); !ok {
			return "", "", ""
		}
	}
	return p.ID, w.Path, strings.TrimPrefix(strings.TrimPrefix(real, w.Path), "/")
}

// PullRequestChecks implements plugin.FactSource.
func (f pluginFacts) PullRequestChecks(ctx context.Context, slug string, number int) (plugin.CheckList, error) {
	d, err := f.gh.PullRequest(ctx, slug, number)
	if err != nil {
		return plugin.CheckList{}, err
	}
	out := make([]plugin.CheckRun, len(d.Checks))
	for i, c := range d.Checks {
		out[i] = plugin.CheckRun{Name: c.Name, Workflow: c.Workflow, Status: publicvalue.Word(c.Status), Conclusion: publicvalue.Word(c.Conclusion),
			App: c.App, URL: c.URL, StartedAt: c.StartedAt, CompletedAt: c.CompletedAt}
	}
	l := plugin.CheckList{Runs: out, Head: d.PullRequest.HeadSHA, Truncated: d.ChecksTruncated, Failure: d.LastError}
	if n := d.PullRequest.Checks.Total; l.Failure == "" && !l.Truncated && n > len(out) {
		// The counts are the newest that any answer had, and the list may be a little older.
		l.Failure = fmt.Sprintf("GitHub counts %d checks and %d were read", n, len(out))
	}
	return l, nil
}

// threadPullRequest is pr.get's thread → pull request: the first of the thread's.
func (f pluginFacts) threadPullRequest(_ context.Context, id string) (string, int, bool) {
	t, ok := f.Thread(id)
	if !ok || len(t.PullRequests) == 0 {
		return "", 0, false
	}
	return t.PullRequests[0].Slug, t.PullRequests[0].Number, true
}
