package thread

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
)

// Links taken off by hand: thread.pr.link --linked=false. The link leaves the thread, and a
// row of source LinkOff takes its place, so that what linked it does not link it again: Claude's
// pr-link record is read again with the transcript, a branch's pull request is matched at every
// poll, and a child's links go up to its creator. Only a link by hand, or a review handed to the
// thread, puts it back (clearOffLocked). Copies the thread's links gave its creators stay theirs.

// UnlinkPullRequest takes the pull request ref names (a GitHub pull request URL or
// "owner/name#123") off thread id, and keeps it off. It returns the thread and whether the
// thread had the link; one that it did not have is kept off all the same, and nothing the API
// shows changes then. ErrInvalidArgument for anything that is not a GitHub pull request.
func (m *Manager) UnlinkPullRequest(ctx context.Context, id, ref string) (Thread, bool, error) {
	slug, number, err := ParsePullRequestLink(ref)
	if err != nil {
		return Thread{}, false, err
	}
	url := pullRequestURL(m.canonicalPullRequestSlug(ctx, slug, number), number)
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, err := m.record(id)
	if err != nil {
		return Thread{}, false, err
	}
	same := func(u string) bool { return SamePullRequestURL(u, url) }
	i := slices.IndexFunc(rec.s.LinkedPullRequests, func(l LinkedPullRequest) bool { return same(l.URL) })
	had := i >= 0
	if had {
		url = rec.s.LinkedPullRequests[i].URL // its row's spelling
	} else if slices.ContainsFunc(rec.s.PullRequestsOff, same) {
		return rec.s, false, nil
	}
	if err := saveLinkOff(ctx, m.opts.DB, rec.s.ID, url, LinkedPullRequest{Slug: slug, Number: number, URL: url, LinkedAt: m.opts.Now()}); err != nil {
		return Thread{}, false, err
	}
	rec.s.PullRequestsOff = append(slices.Clip(rec.s.PullRequestsOff), url)
	if had {
		rec.s.LinkedPullRequests = slices.Delete(slices.Clone(rec.s.LinkedPullRequests), i, i+1)
		m.commitLocked(rec, false)
	} else {
		m.rebuildLocked()
	}
	m.log.Info("pull request taken off by hand", "thread", id, "pr", url, "was_linked", had)
	return rec.s, had, nil
}

// withoutOff are the links whose URL is not one of off.
func withoutOff(links []LinkedPullRequest, off []string) []LinkedPullRequest {
	if len(off) == 0 {
		return links
	}
	return slices.DeleteFunc(slices.Clone(links), func(l LinkedPullRequest) bool {
		return slices.ContainsFunc(off, func(u string) bool { return SamePullRequestURL(u, l.URL) })
	})
}

// clearOffLocked lets url be linked to rec again: a link by hand or a review asks for it. It
// reports a failure to forget the mark, which would block the link's row. Callers hold m.mu.
func (m *Manager) clearOffLocked(rec *record, url string) error {
	i := slices.IndexFunc(rec.s.PullRequestsOff, func(u string) bool { return SamePullRequestURL(u, url) })
	if i < 0 {
		return nil
	}
	if err := deleteLinks(context.Background(), m.opts.DB, rec.s.ID, []string{rec.s.PullRequestsOff[i]}); err != nil {
		return err
	}
	rec.s.PullRequestsOff = slices.Delete(slices.Clone(rec.s.PullRequestsOff), i, i+1)
	return nil
}

// saveLinkOff replaces thread threadID's row for url, if any, with one that keeps it off.
func saveLinkOff(ctx context.Context, db *sql.DB, threadID, url string, l LinkedPullRequest) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("thread: take link %s off %s: %w", url, threadID, err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, q := range []string{
		`DELETE FROM thread_pull_request_reviews WHERE thread_id = ? AND url = ?`,
		`DELETE FROM thread_pull_requests WHERE thread_id = ? AND url = ?`,
	} {
		if _, err := tx.ExecContext(ctx, q, threadID, url); err != nil {
			return fmt.Errorf("thread: take link %s off %s: %w", url, threadID, err)
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO thread_pull_requests (thread_id, slug, number, url, linked_at, source, via_thread_id, head)
		VALUES (?, ?, ?, ?, ?, ?, '', '')`, threadID, l.Slug, l.Number, url, millis(l.LinkedAt), string(LinkOff)); err != nil {
		return fmt.Errorf("thread: take link %s off %s: %w", url, threadID, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("thread: take link %s off %s: %w", url, threadID, err)
	}
	return nil
}
