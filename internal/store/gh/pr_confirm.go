package gh

import (
	"context"
	"slices"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// What follows a write that GitHub confirmed. All of them go the same way: the answer goes
// into the record, the detail and the lists, then the events go out, and the caller gets the
// reply after that. It runs on the worker, as part of the write's job, so it happens whether
// or not the caller is still there.

// confirmed is what the answer to a write said.
type confirmed struct {
	// own is what it changed of the fields that every list shows, with the updatedAt that the
	// write left.
	own ownWrite
	// detail changes what only the detail has; nil when it changed nothing there. Like
	// ownWrite.rest it is made again on an answer from before the write.
	detail func(*FullPullRequest)
	// lists are the ones that it may move the pull request in or out of (stateLists, ...).
	lists []string
}

// confirm shows what GitHub confirmed of a write to k, and polls soon for what the answer did
// not say. Nothing is published before all of it is in place.
func (s *Store) confirm(ctx context.Context, k fullKey, c confirmed) {
	// The detail may be in SQLite only, and would come back as it was.
	_, _, loaded := s.loadFull(ctx, k)
	was, _ := s.records.get(k)
	o := s.records.write(k, c.own)
	row, ok := s.full.patch(k, o.pr, detailWrite{change: c.detail, updatedAt: c.own.updatedAt, sent: s.reqSeq.Load(), at: s.opts.Now()})
	s.prDetails.markStale(k)
	s.touchHot(k, o.pr, true)
	lists, needs := s.updateLists(noSearch, func(_ *Snapshot, v viewpoint) {
		if len(c.lists) > 0 && o.pr.ID != "" {
			s.marks.set(k, o.pr.ID, c.lists, v.membership(was, false), s.polledLists, v.now)
		}
	})
	s.pollSoon()

	events := []bus.Event{detailUpdated(k, false)}
	if lists {
		events = append(events, s.dashboardUpdated())
	}
	if o.changed || loaded.changed {
		ids := map[string]bool{o.pr.ID: true}
		events = slices.Concat(events, s.branchesUpdated(ids), s.detailsUpdated(ids, k))
		delete(needs, o.pr.ID)
	}
	events = slices.Concat(events, s.needsMoved(needs, nil))
	s.publish(events...)
	// Whoever reads has all of it from memory, so nobody waits for SQLite.
	if ok {
		if err := s.cache.saveActivity(ctx, activityFull+k.String(), row.FetchedAt, row); err != nil {
			s.log.Warn("gh cache write failed", "err", err)
		}
	}
	s.log.Debug("gh write shown before GitHub's lists have it", "pr", k.String())
}

// unsure is for a write that may have changed k, when GitHub's answer does not tell: whoever
// shows k reads it again, and the lists are polled soon.
func (s *Store) unsure(ctx context.Context, k fullKey) {
	s.invalidateFull(ctx, k)
	s.pollSoon()
}

// tryAgainAt is when a repeated write is sent again, for people.
func tryAgainAt(now time.Time) string {
	return now.Add(writeMemoTTL).Local().Format(time.TimeOnly)
}
