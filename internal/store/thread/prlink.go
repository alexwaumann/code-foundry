package thread

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
	"time"
)

// Linked pull requests.
//
// Claude Code writes a "pr-link" record to the session's transcript whenever it sees a
// pull request for the thread's repository (one it created, one a subagent created in
// another worktree, one named in a prompt):
//
//	{"type":"pr-link","sessionId":"…","prNumber":5,"prUrl":"https://github.com/o/r/pull/5",
//	 "prRepository":"o/r","timestamp":"2026-10-09T18:24:11.771Z"}
//
// The record is re-emitted at nearly every turn boundary for the rest of the session
// and tracks the latest pull request seen, so it can flip back to an earlier one. A
// thread's links are therefore every distinct URL, deduplicated by URL ignoring case
// (SamePullRequestURL), in first-seen order, and never removed, but for some branch
// links and their child copies (prlink_branch.go).
//
// A thread also has every link of the threads it created, transitively
// (prlink_children.go): a link is copied up the CreatedBy chain as it arrives. And the
// daemon links the pull requests whose head is a branch the thread works on
// (prlink_branch.go), a user or agent may link one by hand (prlink_manual.go), and a
// thread handed a pull request to review has it linked as a review (prlink_review.go).

// LinkSource is where a thread's link came from. Stored, not yet on the API.
type LinkSource string

const (
	LinkClaude LinkSource = "claude" // a pr-link record in the thread's own transcript
	LinkChild  LinkSource = "child"  // copied from a thread this thread created
	LinkBranch LinkSource = "branch" // a pull request whose head is a branch the thread works on
	LinkManual LinkSource = "manual" // linked by hand (thread.pr.link; prlink_manual.go)
	// LinkOff is a row that is no link: the pull request was taken off by hand, and stays
	// off (Thread.PullRequestsOff; prlink_off.go).
	LinkOff LinkSource = "off"
)

// LinkedPullRequest is a pull request linked to the thread.
type LinkedPullRequest struct {
	Slug     string // "owner/name"
	Number   int
	URL      string
	LinkedAt time.Time // first pr-link record for URL; the time it was seen if absent
	Source   LinkSource
	// ViaThreadID is, for LinkChild, the thread's direct child the link came through
	// (not the descendant that linked it first); "" otherwise.
	ViaThreadID string
	// Head is, for LinkBranch, the head branch the daemon matched the pull request on;
	// "" for a branch link made before it was recorded (prlink_branch.go resolves those)
	// and for other sources. Stored, not on the API.
	Head string
	// Role is LinkReview when pr.task review handed the thread this pull request
	// to review (prlink_review.go); "" otherwise. Orthogonal to Source, and never on a
	// child copy (asChildLinks).
	Role LinkRole
	// ReviewHeadSHA is, for LinkReview, the pull request's head commit at the latest
	// hand-off ("" when it was not known); ReviewedAt that hand-off's time. Zero otherwise.
	ReviewHeadSHA string
	ReviewedAt    time.Time
}

// LinkRole is what a link is to its thread beyond where it came from (LinkSource).
type LinkRole string

const (
	LinkPlain  LinkRole = ""       // a link and nothing more
	LinkReview LinkRole = "review" // the thread was handed the pull request to review
)

var quotedPRLink = []byte(`"pr-link"`)

type prLinkRecord struct {
	Type         string `json:"type"`
	PRNumber     int    `json:"prNumber"`
	PRURL        string `json:"prUrl"`
	PRRepository string `json:"prRepository"`
	Timestamp    string `json:"timestamp"`
}

// parsePRLink reads one transcript line. Lines that cannot be a pr-link record are
// rejected by a byte search before any JSON decoding: this runs on every line.
func parsePRLink(line []byte) (LinkedPullRequest, bool) {
	if !bytes.Contains(line, quotedPRLink) {
		return LinkedPullRequest{}, false
	}
	var rec prLinkRecord
	if err := json.Unmarshal(line, &rec); err != nil || rec.Type != "pr-link" {
		return LinkedPullRequest{}, false
	}
	if rec.PRURL == "" || rec.PRNumber <= 0 || rec.PRRepository == "" {
		return LinkedPullRequest{}, false
	}
	l := LinkedPullRequest{Slug: rec.PRRepository, Number: rec.PRNumber, URL: rec.PRURL, Source: LinkClaude}
	if ts, err := time.Parse(time.RFC3339Nano, rec.Timestamp); err == nil {
		l.LinkedAt = ts
	}
	return l, true
}

// SamePullRequestURL reports whether two links' URLs are the same pull request. GitHub
// owner and repository names are case-insensitive, and the sources do not agree on
// case (a link typed by hand, Claude's record, the GitHub store's URL), so every place
// that deduplicates links compares with it, never with ==.
func SamePullRequestURL(a, b string) bool { return strings.EqualFold(a, b) }

// mergeLinks appends the links in add whose URL is not in cur (nor earlier in add),
// URLs compared by SamePullRequestURL. It never writes into cur's backing array:
// snapshots share it. added is what was new.
func mergeLinks(cur, add []LinkedPullRequest) (merged, added []LinkedPullRequest) {
	for _, l := range add {
		dup := func(x LinkedPullRequest) bool { return SamePullRequestURL(x.URL, l.URL) }
		if slices.ContainsFunc(cur, dup) || slices.ContainsFunc(added, dup) {
			continue
		}
		added = append(added, l)
	}
	if len(added) == 0 {
		return cur, nil
	}
	return append(slices.Clip(cur), added...), added
}

// scanPRLinks reads the first limit bytes of the transcript at path (all of it when
// limit <= 0) and returns its pr-link records in file order.
func scanPRLinks(path string, limit int64) ([]LinkedPullRequest, error) {
	var out []LinkedPullRequest
	err := scanLines(path, limit, func(line []byte) {
		if l, ok := parsePRLink(line); ok {
			out = append(out, l)
		}
	})
	return out, err
}

// linkPullRequests adds the links whose URL the thread does not have yet, persists
// them, and publishes the thread, then copies the new ones up its CreatedBy chain
// (propagateLinksLocked). Links without a time get now (links is modified: the caller
// gives it up). Returns how many were new to the thread; a repeat of a known URL
// changes nothing and publishes nothing.
func (m *Manager) linkPullRequests(id string, links []LinkedPullRequest) int {
	if len(links) == 0 {
		return 0
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.recs[id]
	if !ok {
		return 0
	}
	now := m.opts.Now()
	for i := range links {
		if links[i].LinkedAt.IsZero() {
			links[i].LinkedAt = now
		}
	}
	added := m.addLinksLocked(rec, links)
	m.propagateLinksLocked(id, added)
	return len(added)
}
