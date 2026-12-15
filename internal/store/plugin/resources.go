package plugin

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// DiffPartBytes keeps even a base64-encoded, non-UTF8 patch under the 2 MiB result limit.
const DiffPartBytes = 1 << 20

func validPRPath(path string) bool {
	return len(path) <= 4096 && fs.ValidPath(path) && path != "." && !strings.ContainsAny(path, "\x00\r\n")
}

// ResourceQuery is also the cache key. Only viewer-wide data can be shared
// without an installation or context in this key. Never put page state here.
type ResourceQuery struct {
	Name, Repo, Branch, Query    string
	HeadSHA, Revision, Path, URL string
	Part                         int
	Number                       int32
	Projects                     bool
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
	q := ResourceQuery{Name: req.Command}
	_, err := pageFields(req, spec, map[string]any{
		"headSha": &q.HeadSHA, "part": &q.Part, "revision": &q.Revision, "path": &q.Path, "url": &q.URL,
		"repo": &q.Repo, "number": &q.Number, "branch": &q.Branch, "projects": &q.Projects, "query": &q.Query,
	})
	if err != nil {
		return q, err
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
	if q.Name == "pr.image" {
		u, err := url.Parse(q.URL)
		if err != nil || !githubImage(u) || len(q.URL) > 4096 {
			return q, fmt.Errorf("%w: expected a GitHub image URL", ErrInvalidArgument)
		}
	} else if spec.OneShot {
		if !gh.IsCommitSHA(q.HeadSHA) {
			return q, fmt.Errorf("%w: expected the full pull request head SHA", ErrInvalidArgument)
		}
		q.HeadSHA = strings.ToLower(q.HeadSHA)
		switch q.Name {
		case "pr.file":
			if !validPRPath(q.Path) {
				return q, fmt.Errorf("%w: expected a repository-relative file path", ErrInvalidArgument)
			}
		case "pr.diff":
			if q.Part < 0 || q.Part >= gh.PullRequestDiffMax/DiffPartBytes || (q.Part == 0) != (q.Revision == "") {
				return q, fmt.Errorf("%w: expected the first diff part or its revision and a continuation", ErrInvalidArgument)
			}
			if q.Part > 0 {
				if b, err := hex.DecodeString(q.Revision); err != nil || len(b) != 32 {
					return q, fmt.Errorf("%w: invalid diff revision", ErrInvalidArgument)
				}
			}
		}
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
	if q.Name == "pr.image" {
		return resourceResult(m.readPRImage(ctx, q))
	}
	return resourceResult(m.opts.Resources.ReadResource(ctx, q))
}

func resourceResult(data json.RawMessage, err error) ResourceSnapshot {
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

// An installation page or an artifact edition owns a subscription budget.
type resourceOwner struct {
	page             *FrontendPage
	artifactDocument string
}

// Each query has one producer and a latest-value mailbox per subscriber.
// Slow documents skip superseded revisions. Dropping the final subscription
// cancels any outstanding request and drops the snapshot immediately.
type resourcePool struct {
	mu     sync.Mutex
	active map[ResourceQuery]*resourceFeed
	counts map[resourceOwner]int
}
type resourceFeed struct {
	revision  uint64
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
	if !req.ReadOnly || !g.spec.Resource || g.spec.OneShot || m.opts.Resources == nil {
		return nil, fmt.Errorf("%w: %q is not a readable resource", ErrFailedPrecondition, req.Command)
	}
	q, err := resourceQuery(req, g.spec)
	if err != nil {
		return nil, err
	}
	return m.watchResource(ctx, q, resourceOwner{page: g.page}, g.page.done, g.page.owner.stop)
}

// Both callers authorize before entering the shared pool. Each subscriber
// has its own lifetime, even when the underlying PR query is identical.
func (m *Manager) watchResource(ctx context.Context, q ResourceQuery, owner resourceOwner, done, stop <-chan struct{}) (<-chan ResourceSnapshot, error) {
	p := &m.resources
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.active == nil {
		p.active = make(map[ResourceQuery]*resourceFeed)
		p.counts = make(map[resourceOwner]int)
	}
	if p.counts[owner] >= 16 {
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
	p.counts[owner]++
	if f.latest.Data != nil || f.latest.Err != nil {
		ch <- f.latest
	}
	go func() {
		select {
		case <-ctx.Done():
		case <-done:
		case <-stop:
		}
		p.mu.Lock()
		defer p.mu.Unlock()
		delete(f.listeners, ch)
		p.counts[owner]--
		if p.counts[owner] == 0 {
			delete(p.counts, owner)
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

// Caller holds the pool lock. A completed refresh supersedes a read
// that started with an older cached value.
func (f *resourceFeed) publish(next ResourceSnapshot) {
	f.revision++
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

// missedUpdates returns a check for events sub dropped since the last check.
// A dropped event may have been the only one for this query. One read started
// after the check covers it and everything still queued, since stores publish
// after they change, so the check also empties the queue. Another miss then
// takes another full queue, which bounds the reads in a storm.
func missedUpdates[T any](sub *bus.Subscription[T]) func() bool {
	var seen uint64
	return func() bool {
		if sub.Dropped() == seen {
			return false
		}
		for range len(sub.C()) {
			<-sub.C()
		}
		seen = sub.Dropped()
		return true
	}
}

// Subscribe before reading. A change that races a slow initial load is
// observed on the next pass. The regular GitHub poller owns network work.
func (m *Manager) runResource(ctx context.Context, q ResourceQuery, f *resourceFeed) {
	b := m.opts.Bus
	viewer := bus.Subscribe[gh.ViewerUpdated](b, 1)
	defer viewer.Close()
	var dashboard <-chan gh.DashboardUpdated
	var polled <-chan gh.Polled
	var detail <-chan gh.PullRequestDetailUpdated
	var branch <-chan gh.BranchPullRequestsUpdated
	var missed func() bool // set with detail and branch, whose events are filtered
	switch q.Name {
	case "pr.dashboard":
		sub := bus.Subscribe[gh.DashboardUpdated](b, 1)
		defer sub.Close()
		dashboard = sub.C()
		// An empty first poll or a change to just the freshness
		// timestamps need not publish DashboardUpdated.
		polls := bus.Subscribe[gh.Polled](b, 1)
		defer polls.Close()
		polled = polls.C()
	case "pr.detail", "pr.reviewers":
		sub := bus.Subscribe[gh.PullRequestDetailUpdated](b, 64)
		defer sub.Close()
		detail, missed = sub.C(), missedUpdates(sub)
	case "pr.branch":
		sub := bus.Subscribe[gh.BranchPullRequestsUpdated](b, 64)
		defer sub.Close()
		branch, missed = sub.C(), missedUpdates(sub)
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
		p := &m.resources
		p.mu.Lock()
		revision := f.revision
		p.mu.Unlock()
		next := m.readResource(ctx, q)
		p.mu.Lock()
		if revision == f.revision {
			f.publish(next)
		}
		p.mu.Unlock()
	wait:
		for {
			select {
			case <-ctx.Done():
				return
			case <-viewer.C():
			case <-dashboard:
			case <-polled:
			case <-renew:
			case e := <-detail:
				if !missed() && (e.Slug != q.Repo || e.Number != int(q.Number) || (q.Name == "pr.reviewers" && e.Unchanged)) {
					continue
				}
			case e := <-branch:
				if !missed() && (e.Slug != q.Repo || e.HeadRef != q.Branch) {
					continue
				}
			}
			break wait
		}
	}
}
