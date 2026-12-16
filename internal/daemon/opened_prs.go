package daemon

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Pull requests that an agent opened. Claude Code records each `gh pr create` in the
// transcript, and the thread store links it. The GitHub store would only hear of it when its
// searches have it, a minute or more later, so it is told and reads that one, unless it knows
// it by then. Only links as new as that are told: an old transcript that is read again has
// many.

// openedWithin is how old a link may be. GitHub's searches have the pull request by then.
const openedWithin = 10 * time.Minute

// openedPullRequests is the part of the GitHub store that is told. *gh.Store implements it.
type openedPullRequests interface {
	PullRequestOpened(ctx context.Context, slug string, number int) error
}

var _ openedPullRequests = (*gh.Store)(nil)

// openedLinks keeps what was told, so that each pull request is told once however many
// threads link it and however often those change.
type openedLinks map[gh.PullRequestRef]time.Time

// next are the pull requests of th that are to be told now.
func (o openedLinks) next(th thread.Thread, now time.Time) []gh.PullRequestRef {
	for ref, at := range o {
		if now.Sub(at) >= openedWithin {
			delete(o, ref) // its link is too old by now to be told again
		}
	}
	var out []gh.PullRequestRef
	for _, l := range th.LinkedPullRequests {
		ref := gh.PullRequestRef{Slug: strings.ToLower(l.Slug), Number: l.Number}
		if _, told := o[ref]; told || l.Source != thread.LinkClaude || now.Sub(l.LinkedAt) >= openedWithin {
			continue
		}
		o[ref] = now
		out = append(out, ref)
	}
	return out
}

// startOpenedPullRequests tells prs of the pull requests that threads are newly linked to by
// their transcripts. The returned func stops it.
func startOpenedPullRequests(ctx context.Context, log *slog.Logger, prs openedPullRequests, b *bus.Bus) func() {
	ctx, cancel := context.WithCancel(ctx)
	threads := bus.Subscribe[thread.Event](b, 256)
	var wg sync.WaitGroup
	wg.Go(func() {
		defer threads.Close()
		told := openedLinks{}
		for {
			select {
			case <-ctx.Done():
				return
			case ev, open := <-threads.C():
				if !open {
					return
				}
				e, ok := ev.(thread.Updated)
				if !ok {
					continue
				}
				for _, ref := range told.next(e.Thread, time.Now()) {
					wg.Go(func() {
						if err := prs.PullRequestOpened(ctx, ref.Slug, ref.Number); err != nil && ctx.Err() == nil {
							log.Debug("reading a new pull request failed", "pr", ref.String(), "err", err)
						}
					})
				}
			}
		}
	})
	return func() {
		cancel()
		wg.Wait()
	}
}
