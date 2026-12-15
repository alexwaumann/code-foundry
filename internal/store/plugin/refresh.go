package plugin

import (
	"strconv"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A manual refresh already fetched this detail. Deliver it to the same
// authorized watch as a normal read without waiting for the change event.
// An action-only caller still receives no record. The event remains the
// reconciliation path for other clients and later changes.
func (p *resourcePool) refreshing(args map[string]string) func(any) {
	slug, err := gh.NormalizeSlug(args["repo-slug"])
	n, e := strconv.ParseInt(args["number"], 10, 32)
	if err != nil || e != nil || n < 1 {
		return nil
	}
	target := pageapi.PullRequestTarget{Repo: slug, Number: int32(n)}
	key := keyOf(pageapi.PRDetail.Operation, target)
	p.mu.Lock()
	f := p.active[key]
	if f == nil {
		p.mu.Unlock()
		return nil
	}
	revision := f.revision
	p.mu.Unlock()
	return func(result any) {
		d, ok := result.(*v1.PullRequestDetail)
		if !ok || d.GetLastError() != "" || d.GetPullRequest().GetNumber() != target.Number {
			return
		}
		repo, err := gh.NormalizeSlug(d.GetPullRequest().GetRepoSlug())
		if err != nil || repo != target.Repo {
			return
		}
		next := resourceResult(ProtoJSON(&v1.GetPullRequestDetailResponse{Detail: d}))
		if next.Err != nil {
			return
		}
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.active[key] == f && f.revision == revision {
			f.publish(next)
		}
	}
}
