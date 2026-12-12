package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// ResourceQuery is also the cache key. Only viewer-wide data can be shared
// without an installation or context in this key. Never put page state here.
type ResourceQuery struct {
	Name, Repo, Branch, Query string
	Number                    int32
	Projects                  bool
}

// ResourceReader reads the same snapshots as the native client.
type ResourceReader interface {
	ReadResource(context.Context, ResourceQuery) (json.RawMessage, error)
}

// ResourceSnapshot holds one complete value or an error, never a delta.
type ResourceSnapshot struct {
	Data json.RawMessage
	Err  error
}

func resourceQuery(req FrontendCall, spec pluginsdk.PageCommandSpec) (ResourceQuery, error) {
	var fields map[string]json.RawMessage
	var q ResourceQuery
	if len(req.ArgsJSON) > 8<<10 || json.Unmarshal([]byte(req.ArgsJSON), &fields) != nil || fields == nil {
		return q, fmt.Errorf("%w: expected a resource argument object of at most 8 KiB", ErrInvalidArgument)
	}
	q.Name = req.Command
	for key, val := range fields {
		if !slices.Contains(spec.Args, key) {
			return q, fmt.Errorf("%w: %s does not accept %q", ErrInvalidArgument, q.Name, key)
		}
		var dest any
		switch key {
		case "repo":
			dest = &q.Repo
		case "branch":
			dest = &q.Branch
		case "number":
			dest = &q.Number
		case "projects":
			dest = &q.Projects
		case "query":
			dest = &q.Query
		}
		if dest == nil || string(val) == "null" || json.Unmarshal(val, dest) != nil {
			return q, fmt.Errorf("%w: invalid %s argument %q", ErrInvalidArgument, q.Name, key)
		}
	}
	if slices.Contains(spec.Args, "repo") {
		slug, err := gh.NormalizeSlug(q.Repo)
		if err != nil {
			return q, fmt.Errorf("%w: repo must be owner/name", ErrInvalidArgument)
		}
		q.Repo = slug
	}
	if slices.Contains(spec.Args, "number") && q.Number < 1 {
		return q, fmt.Errorf("%w: number must be a positive integer", ErrInvalidArgument)
	}
	if slices.Contains(spec.Args, "branch") && (strings.TrimSpace(q.Branch) == "" || len(q.Branch) > 1024 || strings.ContainsAny(q.Branch, "\x00\r\n")) {
		return q, fmt.Errorf("%w: expected a branch name", ErrInvalidArgument)
	}
	if len(q.Query) > 256 {
		return q, fmt.Errorf("%w: reviewer search is limited to 256 bytes", ErrInvalidArgument)
	}
	return q, nil
}

func (m *Manager) readResource(ctx context.Context, q ResourceQuery) ResourceSnapshot {
	if m.opts.Resources == nil {
		return ResourceSnapshot{Err: fmt.Errorf("%w: resource unavailable", ErrFailedPrecondition)}
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	data, err := m.opts.Resources.ReadResource(ctx, q)
	if err != nil {
		return ResourceSnapshot{Err: fmt.Errorf("%w: %w", ErrFailedPrecondition, err)}
	}
	if len(data) > 2<<20 {
		return ResourceSnapshot{Err: fmt.Errorf("%w: resource exceeds 2 MiB", ErrFailedPrecondition)}
	}
	if !json.Valid(data) {
		return ResourceSnapshot{Err: fmt.Errorf("%w: invalid resource response", ErrFailedPrecondition)}
	}
	return ResourceSnapshot{Data: data}
}

// Each query has one producer and a latest-value mailbox per subscriber.
// Slow documents skip superseded revisions. Dropping the final subscription
// cancels any outstanding request and drops the snapshot immediately.
type resourcePool struct {
	mu     sync.Mutex
	active map[ResourceQuery]*resourceFeed
	counts map[*FrontendPage]int
}
type resourceFeed struct {
	cancel    context.CancelFunc
	latest    ResourceSnapshot
	listeners map[chan ResourceSnapshot]struct{}
}

// WatchFrontendResource validates each new consumer, including cache hits.
func (m *Manager) WatchFrontendResource(ctx context.Context, req FrontendCall) (<-chan ResourceSnapshot, error) {
	g, err := m.authorizePage(req)
	if err != nil {
		return nil, err
	}
	if !req.ReadOnly || !g.spec.Resource || m.opts.Resources == nil {
		return nil, fmt.Errorf("%w: %q is not a readable resource", ErrFailedPrecondition, req.Command)
	}
	q, err := resourceQuery(req, g.spec)
	if err != nil {
		return nil, err
	}
	p := &m.resources
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.active == nil {
		p.active = make(map[ResourceQuery]*resourceFeed)
		p.counts = make(map[*FrontendPage]int)
	}
	if p.counts[g.page] >= 16 {
		return nil, fmt.Errorf("%w: too many subscriptions for this page", ErrFailedPrecondition)
	}
	f := p.active[q]
	if f == nil {
		shared, cancel := context.WithCancel(context.Background())
		f = &resourceFeed{cancel: cancel, listeners: make(map[chan ResourceSnapshot]struct{})}
		p.active[q] = f
		go m.runResource(shared, q, f)
	}
	ch := make(chan ResourceSnapshot, 1)
	f.listeners[ch] = struct{}{}
	p.counts[g.page]++
	if f.latest.Data != nil || f.latest.Err != nil {
		ch <- f.latest
	}
	go func() {
		select {
		case <-ctx.Done():
		case <-g.page.done:
		case <-g.page.owner.stop:
		}
		p.mu.Lock()
		defer p.mu.Unlock()
		delete(f.listeners, ch)
		p.counts[g.page]--
		if p.counts[g.page] == 0 {
			delete(p.counts, g.page)
		}
		if len(f.listeners) == 0 {
			delete(p.active, q)
			f.cancel()
		}
		select {
		case <-ch:
		default:
		}
		close(ch)
	}()
	return ch, nil
}

func (p *resourcePool) publish(f *resourceFeed, next ResourceSnapshot) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if next.Err == nil && f.latest.Err == nil && bytes.Equal(next.Data, f.latest.Data) {
		return
	}
	f.latest = next
	for ch := range f.listeners {
		select {
		case <-ch:
		default:
		}
		ch <- next
	}
}

// Subscribe before reading. A change that races a slow initial load is
// observed on the next pass. The regular GitHub poller owns network work.
func (m *Manager) runResource(ctx context.Context, q ResourceQuery, f *resourceFeed) {
	b := m.opts.Bus
	viewer := bus.Subscribe[gh.ViewerUpdated](b, 1)
	defer viewer.Close()
	var dashboard <-chan gh.DashboardUpdated
	var detail <-chan gh.PullRequestDetailUpdated
	var branch <-chan gh.BranchPullRequestsUpdated
	switch q.Name {
	case "pr.dashboard":
		sub := bus.Subscribe[gh.DashboardUpdated](b, 1)
		defer sub.Close()
		dashboard = sub.C()
	case "pr.detail", "pr.reviewers":
		sub := bus.Subscribe[gh.PullRequestDetailUpdated](b, 64)
		defer sub.Close()
		detail = sub.C()
	case "pr.branch":
		sub := bus.Subscribe[gh.BranchPullRequestsUpdated](b, 64)
		defer sub.Close()
		branch = sub.C()
	}
	// Keep host interest alive only while a tab is watching. Do not
	// re-run a search or force an uncached GitHub refresh on a timer.
	var renew <-chan time.Time
	if q.Projects || q.Name == "pr.branch" || q.Name == "pr.detail" {
		tick := time.NewTicker(gh.DefaultHotLease / 2)
		defer tick.Stop()
		renew = tick.C
	}
	for ctx.Err() == nil {
		m.resources.publish(f, m.readResource(ctx, q))
	wait:
		for {
			select {
			case <-ctx.Done():
				return
			case <-viewer.C():
			case <-dashboard:
			case <-renew:
			case e := <-detail:
				if e.Slug != q.Repo || e.Number != int(q.Number) || (q.Name == "pr.reviewers" && e.Unchanged) {
					continue
				}
			case e := <-branch:
				if e.Slug != q.Repo || e.HeadRef != q.Branch {
					continue
				}
			}
			break wait
		}
	}
}
