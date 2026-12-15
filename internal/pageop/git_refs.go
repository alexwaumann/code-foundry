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
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.GitRefs, gitRefs{d}) })
}

const refsPageItems = 2000

// gitRefs lists a project's branches, from the store's list for the app's own pickers.
type gitRefs struct{ Deps }

func (gitRefs) Normalize(a *pageapi.GitRefsArgs) error {
	if a.ProjectID == "" {
		return errors.New("expected a project's id")
	}
	return checkAfter(a.After)
}

func (p gitRefs) Read(ctx context.Context, a pageapi.GitRefsArgs) (pageapi.ProjectRefs, error) {
	st, err := p.gitStatus(a.ProjectID)
	if err != nil {
		return pageapi.ProjectRefs{}, err
	}
	if st.State == project.GitNone {
		return pageapi.ProjectRefs{}, errNotGit
	}
	r, err := p.Git.ListRefs(ctx, a.ProjectID)
	if err != nil {
		return pageapi.ProjectRefs{}, compareError(ctx, err, "listing this project's branches")
	}
	out := pageapi.ProjectRefs{DefaultBranch: r.DefaultBranch, DefaultRef: r.DefaultRef, Total: len(r.Local) + len(r.Remote)}
	list := digest(a.ProjectID, r.DefaultBranch, r.DefaultRef, strings.Join(r.Local, "\n"), strings.Join(r.Remote, "\n"))
	from, id, _ := cutCursor(a.After)
	if a.After != "" && id != list {
		return pageapi.ProjectRefs{}, pageapi.Errorf(pageapi.Changed, "the project's branches have changed since the first page")
	}
	if from > out.Total {
		return pageapi.ProjectRefs{}, errCursor
	}
	all := make([]pageapi.GitRef, 0, out.Total)
	for _, name := range r.Local {
		all = append(all, pageapi.GitRef{Name: name})
	}
	for _, name := range r.Remote {
		all = append(all, pageapi.GitRef{Name: name, Remote: true})
	}
	n, err := pageSize(all[from:], refsPageItems)
	if err != nil {
		return pageapi.ProjectRefs{}, err
	}
	out.Refs = all[from : from+n]
	if from+n < out.Total {
		out.Next = cursor(from+n, list)
	}
	return out, nil
}
