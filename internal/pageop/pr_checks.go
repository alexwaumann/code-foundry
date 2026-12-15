package pageop

import (
	"context"
	"errors"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.PRChecks, prChecks{d}) })
}

// prChecks is what the command pr.checks prints: the checks of a pull request, the one named
// or else that of the tab's thread.
type prChecks struct{ Deps }

func (prChecks) Normalize(a *pageapi.PRChecksArgs) error {
	if a.Repo == "" && a.Number == nil {
		if a.Thread == "" {
			return errors.New("name a pull request with repo and number")
		}
		return nil
	}
	target := pageapi.PullRequestTarget{Repo: a.Repo}
	if a.Number != nil {
		target.Number = *a.Number
	}
	if err := normalizeTarget(&target); err != nil {
		return err
	}
	a.Repo, a.Thread = target.Repo, "" // whoever asks
	return nil
}

func (p prChecks) Read(ctx context.Context, a pageapi.PRChecksArgs) (pageapi.PullRequestChecks, error) {
	slug, number := a.Repo, 0
	if a.Number != nil {
		number = int(*a.Number)
	} else {
		var ok bool
		if slug, number, ok = p.ThreadPullRequest(ctx, string(a.Thread)); !ok {
			return pageapi.PullRequestChecks{}, pageapi.Errorf(pageapi.NotFound, "the thread has no pull request")
		}
	}
	c, err := command.ReadPullRequestChecks(ctx, p.Gh, slug, number)
	if err != nil {
		return pageapi.PullRequestChecks{}, &pageapi.Error{Code: failure(err), Err: err}
	}
	out := pageapi.PullRequestChecks{
		Repo: c.Repo, Number: int32(c.Number), URL: c.URL, HeadSHA: c.HeadSHA, LastError: c.LastError,
		Checks: make([]pageapi.PullRequestCheck, len(c.Checks)),
	}
	for i, check := range c.Checks {
		out.Checks[i] = pageapi.PullRequestCheck{
			Name: check.Name, Status: check.Status, Conclusion: check.Conclusion, Provider: check.Provider, URL: check.URL,
		}
	}
	return out, nil
}
