package pageop

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.GitBranchList, gitBranchList{d}) })
}

const refsPageItems = 2000

// gitBranchList lists a project's branches, from the store's list for the app's own pickers.
type gitBranchList struct{ Deps }

func (gitBranchList) Normalize(a *pageapi.GitBranchListArgs) error {
	if a.Project == "" {
		return errors.New("expected a project's id")
	}
	a.Query, a.Branch = strings.TrimSpace(a.Query), strings.TrimSpace(a.Branch)
	if a.Limit < 0 || a.Limit > refsPageItems {
		return fmt.Errorf("limit is from 1 to %d", refsPageItems)
	}
	if a.Limit == refsPageItems {
		a.Limit = 0 // one spelling of the default
	}
	return checkAfter(a.After)
}

// matches reports whether the branch name, of a remote when remote, is one that a asks for.
func (a branchFilter) matches(name string, remote bool) bool {
	if a.Branch != "" {
		if remote {
			_, branch, _ := strings.Cut(name, "/")
			return branch == a.Branch
		}
		return name == a.Branch
	}
	return a.Query == "" || strings.Contains(strings.ToLower(name), strings.ToLower(a.Query))
}

type branchFilter pageapi.GitBranchListArgs

func (p gitBranchList) Read(ctx context.Context, a pageapi.GitBranchListArgs) (pageapi.ProjectRefs, error) {
	st, err := p.gitStatus(a.Project)
	if err != nil {
		return pageapi.ProjectRefs{}, err
	}
	if st.State == project.GitNone {
		return pageapi.ProjectRefs{}, errNotGit
	}
	r, err := p.Git.ListRefs(ctx, a.Project)
	if err != nil {
		return pageapi.ProjectRefs{}, compareError(ctx, err, "listing this project's branches")
	}
	out := pageapi.ProjectRefs{DefaultBranch: r.DefaultBranch, DefaultRef: r.DefaultRef}
	list := digest(a.Project, r.DefaultBranch, r.DefaultRef, strings.Join(r.Local, "\n"), strings.Join(r.Remote, "\n"))
	from, id, _ := cutCursor(a.After)
	if a.After != "" && id != list {
		return pageapi.ProjectRefs{}, pageapi.Errorf(pageapi.Changed, "the project's branches have changed since the first page")
	}
	f := branchFilter(a)
	all := make([]pageapi.GitRef, 0, len(r.Local)+len(r.Remote))
	for i, name := range r.Local {
		if f.matches(name, false) {
			all = append(all, pageapi.GitRef{Name: name, CommittedAt: utc(r.LocalAt[i])})
		}
	}
	for i, name := range r.Remote {
		if f.matches(name, true) {
			all = append(all, pageapi.GitRef{Name: name, Remote: true, CommittedAt: utc(r.RemoteAt[i])})
		}
	}
	if out.Total = len(all); from > out.Total {
		return pageapi.ProjectRefs{}, errCursor
	}
	most := refsPageItems
	if a.Limit > 0 {
		most = a.Limit
	}
	n, err := pageSize(all[from:], most)
	if err != nil {
		return pageapi.ProjectRefs{}, err
	}
	out.Items = all[from : from+n]
	if out.More = from+n < out.Total; out.More {
		out.Next = cursor(from+n, list)
	}
	return out, nil
}

// Changes are those of the refs on disk. The store publishes CheckoutChanged after each poll,
// save and fetch, and the list is a git command, so one that moved no ref is no change.
func (p gitBranchList) Changes(a pageapi.GitBranchListArgs) []plugin.Change {
	return []plugin.Change{
		plugin.Looked(func() string { return p.Git.RefsRevision(a.Project) },
			plugin.On(p.Bus, func(e project.CheckoutChanged) bool { return e.ProjectID == a.Project })),
		// The project came or went, or has another default branch.
		plugin.On(p.Bus, func(e project.GitStatusChanged) bool { return e.ProjectID == a.Project && e.Path == "" }),
	}
}
