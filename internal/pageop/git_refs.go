package pageop

import (
	"context"
	"errors"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.GitRefs, gitRefs{d}) })
}

const refsPageItems = 2000

// gitRefs lists a project's branches, from the store's list for the app's own pickers.
type gitRefs struct{ Deps }

func (gitRefs) Normalize(a *pageapi.GitRefsArgs) error {
	if a.Project == "" {
		return errors.New("expected a project's id")
	}
	return checkAfter(a.After)
}

func (p gitRefs) Read(ctx context.Context, a pageapi.GitRefsArgs) (pageapi.ProjectRefs, error) {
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
	out := pageapi.ProjectRefs{DefaultBranch: r.DefaultBranch, DefaultRef: r.DefaultRef, Total: len(r.Local) + len(r.Remote)}
	list := digest(a.Project, r.DefaultBranch, r.DefaultRef, strings.Join(r.Local, "\n"), strings.Join(r.Remote, "\n"))
	from, id, _ := cutCursor(a.After)
	if a.After != "" && id != list {
		return pageapi.ProjectRefs{}, pageapi.Errorf(pageapi.Changed, "the project's branches have changed since the first page")
	}
	if from > out.Total {
		return pageapi.ProjectRefs{}, errCursor
	}
	all := make([]pageapi.GitRef, 0, out.Total)
	for i, name := range r.Local {
		all = append(all, pageapi.GitRef{Name: name, CommittedAt: utc(r.LocalAt[i])})
	}
	for i, name := range r.Remote {
		all = append(all, pageapi.GitRef{Name: name, Remote: true, CommittedAt: utc(r.RemoteAt[i])})
	}
	n, err := pageSize(all[from:], refsPageItems)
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
func (p gitRefs) Changes(a pageapi.GitRefsArgs) []plugin.Change {
	return []plugin.Change{
		plugin.Looked(func() string { return p.Git.RefsRevision(a.Project) },
			plugin.On(p.Bus, func(e project.CheckoutChanged) bool { return e.ProjectID == a.Project })),
		// The project came or went, or has another default branch.
		plugin.On(p.Bus, func(e project.GitStatusChanged) bool { return e.ProjectID == a.Project && e.Path == "" }),
	}
}
