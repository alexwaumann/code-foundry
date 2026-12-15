package plugin

import (
	"encoding/json"
	"strconv"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// refreshing is for a command that starts now. If it is a manual refresh of a pull request
// (pr.refresh) that pages watch, the function it returns, nil otherwise, gives them what the
// refresh fetched without waiting for the event of the change, which still brings them and
// every other client up to date. The page that asked gets no record from its action.
//
// A value that reached the pages since the refresh started may be newer than it, and stays;
// a read that started before it ended does not replace it (resourceFeed.publish).
func (m *Manager) refreshing(command string, args map[string]string) func(any) {
	if command != pageapi.PRRefresh.Name {
		return nil
	}
	p, ok := m.providers[pageapi.PRDetail.Name]
	n, err := strconv.ParseInt(args["number"], 10, 32)
	if !ok || err != nil {
		return nil
	}
	target, err := json.Marshal(pageapi.PullRequestTarget{Repo: args["repo-slug"], Number: int32(n)})
	if err != nil {
		return nil
	}
	r, err := m.open(p, pageCall{args: string(target)})
	if err != nil {
		return nil
	}
	return m.resources.refreshing(r, func(result any) (any, bool) {
		d, ok := result.(*v1.PullRequestDetail)
		if !ok || d.GetLastError() != "" || int64(d.GetPullRequest().GetNumber()) != n {
			return nil, false
		}
		asked, err := gh.NormalizeSlug(args["repo-slug"])
		got, gerr := gh.NormalizeSlug(d.GetPullRequest().GetRepoSlug())
		return &v1.GetPullRequestDetailResponse{Detail: d}, err == nil && gerr == nil && asked == got
	})
}

// refreshing is nil if nobody watches r. Otherwise it remembers what they have now, and the
// function it returns publishes the value that of finds in a result, unless they have
// something else by then.
func (p *resourcePool) refreshing(r pageRead, of func(result any) (value any, ok bool)) func(any) {
	p.mu.Lock()
	defer p.mu.Unlock()
	f := p.active[r.key]
	if f == nil {
		return nil
	}
	revision := f.revision
	return func(result any) {
		value, ok := of(result)
		if !ok {
			return
		}
		next := resourceResult(r.encode(value))
		if next.Err != nil {
			return
		}
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.active[r.key] == f && f.revision == revision {
			f.publish(next)
		}
	}
}
