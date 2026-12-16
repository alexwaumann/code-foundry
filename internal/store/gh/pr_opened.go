package gh

import (
	"context"
	"slices"
	"strings"
	"time"
)

// A pull request that was just opened. GitHub has it at once, its searches a minute or so
// later, so until then the lists would lack it while its own page is there. Whatever read
// first tells of it lists it (show, applyPoll): the answer to a revert, the read that
// PullRequestOpened asks for, a poll that finds it on a watched branch. From then on it is as
// after any other write: a mark says which lists it is in (membership), and the searches
// count again once they have it.
//
// The list of its branch needs more than a mark. That one is no search and has every pull
// request of the branch whatever became of it, but the last poll may be from before this one
// was opened. So the branch holds it for as long as a mark would (branchStates.opened).

// PullRequestOpened tells the store that a pull request was just opened by what is not a write
// of its own: gh pr create, of this app or of somebody's. It reads that one, once, and returns
// when it is in the lists. One that is known needs no request, as whatever told of it has
// listed it. One that is not the viewer's, or not new, is read and in no list by that.
func (s *Store) PullRequestOpened(ctx context.Context, slug string, number int) error {
	k, err := fullKeyOf(slug, number)
	if err != nil {
		return err
	}
	known := func() bool { p, ok := s.records.get(k); return ok && !p.Partial }
	if known() {
		return nil
	}
	// It is read also when the caller has stopped waiting: nothing else would before the
	// searches have it.
	return s.submit(ctx, &job{kind: jobFunc, id: "opened|" + k.String(), read: true, promised: true, run: func(ctx context.Context) (any, error) {
		if known() { // a poll was quicker
			return nil, nil
		}
		_, err := s.fetchPullRequest(ctx, k.slug, k.number)
		return nil, err
	}}).err
}

// justOpened reports whether p is the viewer's and so new that the searches may lack it.
func (s *Store) justOpened(p PullRequest, login string, now time.Time) bool {
	return !p.Partial && p.ID != "" && p.State != PullRequestClosed && login != "" && strings.EqualFold(p.Author, login) &&
		!p.CreatedAt.IsZero() && now.Sub(p.CreatedAt) < mergeMarkTTL
}

// listOpened has p in the lists where it belongs if it was just opened. The caller announces
// it.
func (s *Store) listOpened(p PullRequest) {
	now := s.opts.Now()
	if !s.justOpened(p, s.viewerLogin(), now) {
		return
	}
	k := fullKey{strings.ToLower(s.Snapshot().LocalRepo(p.Repo)), p.Number}
	if p.HeadRef != "" && !p.IsCrossRepository {
		s.branches.open(branchKey{k.slug, p.HeadRef}, p, now)
	}
	s.snapMu.Lock()
	defer s.snapMu.Unlock()
	s.marks.open(k, p.ID, s.polledLists, now)
}

// open marks the pull request k, which was just opened, unless a search has it.
func (ms listMarks) open(k fullKey, id string, polled polledLists, now time.Time) {
	for known, m := range ms {
		if known == k || m.id == id {
			return // written to since
		}
	}
	m := listMark{id: id}
	for _, has := range polled.holding(m.is(k)) {
		if has {
			return
		}
	}
	ms.set(k, id, stateLists, nil, polled, now)
}

// openedRow is a pull request that was just opened, in the list of its branch.
type openedRow struct {
	pr PullRequest
	at time.Time
}

// open has p in the list of its branch k for mergeMarkTTL.
func (b *branchStates) open(k branchKey, p PullRequest, now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if slices.ContainsFunc(b.opened[k], func(r openedRow) bool { return r.pr.ID == p.ID }) {
		return
	}
	if b.opened == nil {
		b.opened = map[branchKey][]openedRow{}
	}
	b.opened[k] = append(slices.Clone(b.opened[k]), openedRow{p, now})
}

// shown are the pull requests of the branch k, prs being those that the last poll found: the
// ones opened since come first. The slice is a new one if it has more than prs.
func (b *branchStates) shown(k branchKey, prs []PullRequest) []PullRequest {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.shownLocked(k, prs)
}

func (b *branchStates) shownLocked(k branchKey, prs []PullRequest) []PullRequest {
	for _, r := range b.opened[k] {
		if !slices.ContainsFunc(prs, func(p PullRequest) bool { return p.ID == r.pr.ID }) {
			prs = slices.Concat([]PullRequest{r.pr}, prs)
		}
	}
	return prs
}

// openedNow are the pull requests that a branch holds because they were just opened.
func (b *branchStates) openedNow() []PullRequest {
	b.mu.Lock()
	defer b.mu.Unlock()
	var out []PullRequest
	for _, rows := range b.opened {
		for _, r := range rows {
			out = append(out, r.pr)
		}
	}
	return out
}

// dropOpened lets go of those that were opened mergeMarkTTL ago, and returns the lists that
// have one less by that.
func (b *branchStates) dropOpened(now time.Time) []branchKey {
	b.mu.Lock()
	defer b.mu.Unlock()
	var changed []branchKey
	for k, rows := range b.opened {
		polled := b.m[k].PullRequests
		before := len(b.shownLocked(k, polled))
		rows = slices.DeleteFunc(slices.Clone(rows), func(r openedRow) bool { return now.Sub(r.at) >= mergeMarkTTL })
		if b.opened[k] = rows; len(rows) == 0 {
			delete(b.opened, k)
		}
		if len(b.shownLocked(k, polled)) != before {
			changed = append(changed, k)
		}
	}
	return changed
}
