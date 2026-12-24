package thread

import (
	"context"
	"slices"
	"strings"
)

// Review links: a thread handed a pull request to review (pr.task review) has it
// linked as a review (Role LinkReview), with the pull request's head commit at the
// hand-off (ReviewHeadSHA) and its time (ReviewedAt). The role is orthogonal to the
// link's source: a link the thread already had keeps its row and gains the role, and a
// new one is linked as by hand (LinkManual). A review link is never removed by the
// daemon: a branch row or a child copy becomes manual first (keepManualLocked), so
// neither SettleBranchLinks nor a member's removal (dropBranchLinks) can drop it. The
// role is the thread's own: the copies up the CreatedBy chain carry none (asChildLinks),
// so a parent that inherits the link does not become a review thread.

// LinkReviewPullRequest links the pull request ref names (as LinkPullRequest) to thread
// id as a review of headSHA, the pull request's head commit at the hand-off: it creates
// the link (LinkManual) when the thread has none, then sets the role, the head and the
// time (now). Every call is a hand-off: calling again records the new head (an empty
// headSHA keeps the recorded one) and time, and publishes the thread. It returns the
// thread, the link as the thread has it now, and whether the link was new. Any state.
// ErrInvalidArgument for anything that is not a GitHub pull request.
func (m *Manager) LinkReviewPullRequest(ctx context.Context, id, ref, headSHA string) (Thread, LinkedPullRequest, bool, error) {
	slug, number, err := ParsePullRequestLink(ref)
	if err != nil {
		return Thread{}, LinkedPullRequest{}, false, err
	}
	slug = m.canonicalPullRequestSlug(ctx, slug, number)
	headSHA = strings.TrimSpace(headSHA)
	l := LinkedPullRequest{Slug: slug, Number: number, URL: pullRequestURL(slug, number), Source: LinkManual}
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, err := m.record(id)
	if err != nil {
		return Thread{}, LinkedPullRequest{}, false, err
	}
	now := m.opts.Now()
	if i := slices.IndexFunc(rec.s.LinkedPullRequests, func(x LinkedPullRequest) bool { return SamePullRequestURL(x.URL, l.URL) }); i >= 0 {
		l = m.keepManualLocked(rec, i)
		l.Role, l.ReviewedAt = LinkReview, now
		if headSHA != "" {
			l.ReviewHeadSHA = headSHA
		}
		if err := saveReview(context.Background(), m.opts.DB, rec.s.ID, l); err != nil {
			m.log.Error("persist review link", "thread", id, "pr", l.URL, "err", err)
		}
		links := slices.Clone(rec.s.LinkedPullRequests) // snapshots share the backing array
		links[i] = l
		rec.s.LinkedPullRequests = links
		m.commitLocked(rec, false)
		m.log.Info("pull request marked as a review", "thread", id, "pr", l.URL, "head", l.ReviewHeadSHA)
		return rec.s, l, false, nil
	}
	// Handing it the review is asking for the link, also one that was taken off.
	if err := m.clearOffLocked(rec, l.URL); err != nil {
		return Thread{}, LinkedPullRequest{}, false, err
	}
	l.LinkedAt, l.Role, l.ReviewHeadSHA, l.ReviewedAt = now, LinkReview, headSHA, now
	added := m.addLinksLocked(rec, []LinkedPullRequest{l})
	m.propagateLinksLocked(id, added)
	m.log.Info("pull request linked as a review", "thread", id, "pr", l.URL, "head", headSHA)
	return rec.s, l, true, nil
}
