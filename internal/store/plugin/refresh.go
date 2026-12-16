package plugin

import (
	"context"
	"encoding/json"
	"strconv"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// refreshing is for a command that starts now. If it is a manual refresh of a pull request
// (pr.refresh), the function it returns, nil otherwise, gives the pages that watch the pull
// request what there is of it once the refresh is done, without waiting for the event of the
// change, which still brings them and every other client up to date. The page that asked gets no
// record from its action, so its watch has the new one by the time that the action is done.
func (m *Manager) refreshing(command string, args map[string]string) func(context.Context) {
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
	return func(ctx context.Context) { m.resources.refresh(ctx, r) }
}

// refresh reads r for those who watch it, if anybody does. A read that started before this one
// does not replace what it finds (resourceFeed.publish). When another one ends first, nobody
// knows which of the two is newer, so it reads again, as run does.
func (p *resourcePool) refresh(ctx context.Context, r pageRead) {
	for ctx.Err() == nil {
		p.hear()
		p.mu.Lock()
		f := p.active[r.key]
		if f == nil {
			p.mu.Unlock()
			return
		}
		revision, asked := f.revision, p.changes
		p.mu.Unlock()
		next := r.run(context.WithValue(ctx, followedKey{}, true))
		p.hear() // what next shows may have been published since
		p.mu.Lock()
		current := f.revision == revision
		if current && next.Err == nil {
			f.has = max(f.has, asked)
			f.publish(next)
			f.settle()
		}
		p.mu.Unlock()
		if current {
			return
		}
	}
}
