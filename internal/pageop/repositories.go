package pageop

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.RepoGet, repoGet{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.RepoSearch, repoSearch{d}) })
}

// repoGet asks GitHub for one repository.
type repoGet struct{ Deps }

func (repoGet) Normalize(a *pageapi.RepoArgs) error { return normalizeRepo(&a.Repo) }

func (p repoGet) Read(ctx context.Context, a pageapi.RepoArgs) (pageapi.GitHubRepository, error) {
	owner, name, _ := strings.Cut(a.Repo, "/")
	res, err := answer(p.Project.LookupGitHub(ctx, connect.NewRequest(&v1.LookupGitHubRequest{Owner: owner, Name: name})))
	if err != nil {
		return pageapi.GitHubRepository{}, err
	}
	return repositoryOf(res.GetRepository()), nil
}

// repoSearch is a search on GitHub.
type repoSearch struct{ Deps }

func (repoSearch) Normalize(a *pageapi.RepoSearchArgs) error {
	a.Query = strings.TrimSpace(a.Query)
	if a.Query == "" || utf8.RuneCountInString(a.Query) > gh.SearchQueryMax {
		return errors.New("expected what to search for, of at most 256 characters")
	}
	return nil
}

func (p repoSearch) Read(ctx context.Context, a pageapi.RepoSearchArgs) (pageapi.GitHubRepositories, error) {
	res, err := answer(p.Project.SearchGitHub(ctx, connect.NewRequest(&v1.SearchGitHubRequest{Query: a.Query})))
	if err != nil {
		return pageapi.GitHubRepositories{}, err
	}
	n := len(res.GetRepositories())
	out := pageapi.GitHubRepositories{Items: make([]pageapi.GitHubRepository, n), Total: max(n, int(res.GetTotal()))}
	out.More = n < out.Total
	for i, r := range res.GetRepositories() {
		out.Items[i] = repositoryOf(r)
	}
	return out, nil
}
