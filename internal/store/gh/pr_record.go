package gh

import (
	"cmp"
	"maps"
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

// One record per pull request.
//
// GitHub tells about a pull request in many answers: a poll's fingerprints, the details it
// fetches, the fast poll (hot_poll.go), a detail panel's read, a refresh of the checks alone,
// the answer to a write of this store. Each has some of the fields, and they land in any
// order: a read overlaps with a poll, so the order they were sent in does not say which of
// them GitHub answered first. All of them go into the record (observe), by one rule, and
// everything that shows a pull request takes these fields from it. So two answers of the
// store never disagree about one pull request, whichever request brought the news.
//
// The rule (told.order): updatedAt decides where it can. It has steps of a second, and checks
// and mergeability change without it, so two answers with the same updatedAt can still
// differ. Then the one that was asked for after the other was known is the newer. If their
// requests overlapped, nobody knows: the record keeps what it has, and a detail that came
// with such an answer is fetched again (verdict). The fields are ordered in groups, as the
// answers carry them, so one that lacks some neither erases them nor makes them look newer.

// recordsMax is how many records are kept. Those of pull requests that something holds are
// kept however many there are (Store.pruneRecords).
const recordsMax = 1024

// fields are the groups of a pull request's fields that an answer carries.
type fields uint8

const (
	hasState  fields = 1 << iota // updatedAt, the state, the head commit
	hasChecks                    // the head commit's check rollup
	hasMerge                     // draft, mergeable, mergeStateStatus
	hasRest                      // the title, refs, sizes, counts and reviews: the pull request was read whole
	hasAll    = hasState | hasChecks | hasMerge | hasRest
)

// answer is what one answer of GitHub, or a row of SQLite, says about a pull request.
type answer struct {
	pr  PullRequest
	has fields
	// seq is the request (Store.reqSeq), 0 for a row of SQLite.
	seq uint64
	// at is when the request was sent or the row was fetched.
	at time.Time
	// poll: it is a poll's, the regular or the fast one, not of a read someone asked for.
	poll bool
}

// fingerprintAnswer is what a poll's fingerprint says.
func fingerprintAnswer(f prFingerprint, seq uint64, at time.Time) answer {
	a := answer{pr: f.placeholder(), has: hasState, seq: seq, at: at, poll: true}
	if f.HasChecks {
		a.has |= hasChecks
	}
	return a
}

func fingerprintAnswers(fps []prFingerprint, seq uint64, at time.Time) []answer {
	out := make([]answer, len(fps))
	for i, f := range fps {
		out[i] = fingerprintAnswer(f, seq, at)
	}
	return out
}

// hotAnswer is what the fast poll says.
func hotAnswer(h hotNode, seq uint64, at time.Time) answer {
	a := fingerprintAnswer(h.fp, seq, at)
	a.has |= hasMerge
	a.pr.Draft, a.pr.Mergeable, a.pr.MergeStateStatus = h.Draft, h.Mergeable, h.MergeStateStatus
	return a
}

// readAnswer is what a read of the whole pull request says.
func readAnswer(p PullRequest, seq uint64, at time.Time) answer {
	return answer{pr: p, has: hasAll, seq: seq, at: at}
}

// rowAnswer is what a row of SQLite says that was fetched at at.
func rowAnswer(p PullRequest, at time.Time) answer {
	a := readAnswer(p, 0, at)
	if p.Partial {
		a.has = hasState | hasChecks
	}
	return a
}

// order is which of two answers is the newer.
type order int

const (
	unknownOrder order = iota // their requests overlapped
	olderAnswer
	newerAnswer
)

// told is the answer that a group of fields is from.
type told struct {
	updatedAt time.Time // the pull request's, in that answer
	at        time.Time
	seq       uint64
	// sent is the last request sent when the answer was applied: those up to it came
	// before its own or overlapped with it.
	sent uint64
}

// order says whether a is newer than the answer t is from.
func (t told) order(a answer) order {
	switch {
	case a.pr.UpdatedAt.After(t.updatedAt):
		return newerAnswer
	case a.pr.UpdatedAt.Before(t.updatedAt):
		return olderAnswer
	case a.seq > t.sent:
		return newerAnswer
	case a.seq > 0:
		return unknownOrder
	case t.seq == 0 && !a.at.Before(t.at):
		return newerAnswer // of two rows the one fetched last
	}
	return olderAnswer
}

// verdict is what a detail is worth that came with an answer, the best first.
type verdict int

const (
	copyCurrent   verdict = iota
	copyOldChecks         // the checks may be old, the rest is current
	copyOld
)

// pollsToTrust is how many polls in a row have to say what GitHub went back on before an
// older answer is doubted again. Two, as it takes two older ones to be believed.
const pollsToTrust = 2

// record is what is known about one pull request.
type record struct {
	// pr has every field from the newest answer that told it, this store's writes on top.
	pr PullRequest
	// read is how the last read of the whole pull request found it: the poll reads it again
	// when its fingerprint says something else (needsRead).
	read prFingerprint

	state, checks, merge, rest told

	// refused is the last request sent when an answer with an earlier updatedAt than behind
	// was first refused; 0 when none was, or GitHub confirmed the later one since. One that
	// was sent later, also than the last read of all of it, and says so again is taken as it
	// is: GitHub may never catch up with what it once said, and this ends the asking. gaveIn
	// then counts down the polls that have to say the later one, with no older answer between
	// them, before an old answer is refused again.
	refused uint64
	behind  time.Time
	gaveIn  int
	// doubt is the last request sent when an answer that overlapped with the record was found
	// to differ from it. Which is the newer is unknown, so a detail of any answer up to there
	// is worth no more than doubted, also one that agrees.
	doubt   uint64
	doubted verdict

	// wrote are this store's writes that an answer may still be from before, the first one
	// first.
	wrote []ownWrite
	// rechecks counts down the polls that read the pull request again because GitHub was
	// computing its mergeability: one more than are left, 0 when it is known.
	rechecks int
	// baseMoved is the last request sent when a pull request was merged into the same base, with
	// somebody looking at this one: the mergeability is in doubt until baseLooks answers to
	// later ones have it (baseMovedLooks). 0 when it is not.
	baseMoved uint64
	baseLooks int

	// polledAt is when the last poll was sent that covered the whole fingerprint; movedAt is
	// when a poll last saw a change, or this store made one. Between them they say whether a
	// row of SQLite is still what GitHub has (vouches).
	polledAt, movedAt time.Time
	// asked is the last request of a regular poll that asked for the pull request by itself
	// (followedIDs), fastAsked that of a fast poll. Only those count that GitHub answered, with
	// the pull request or without. Who waits longest by them is asked for next.
	asked, fastAsked uint64
	used             uint64 // for pruning
	revision         int64  // PullRequest.Revision
	// requested: GitHub's search for the pull requests that ask for the viewer's review found it
	// (records.view), which is how a request of a team that the viewer is in is known.
	requested bool
}

// ownWrite is a change that this store made. GitHub may answer with what was before it for a
// while, so these fields are kept over the answers until one that has them is from after the
// write: that one has it, or what somebody made of it since. mergeMarkTTL ends it at the
// latest.
type ownWrite struct {
	state      PullRequestState
	mergedAt   time.Time
	draft      *bool
	mergeState MergeStateStatus // with draft
	decision   ReviewDecision
	// rest are the changes of what only a read of the whole pull request has: counts, reviews,
	// review requests. Each is made again on every answer from before the write, so it sets
	// what the write left and never adds to what is there.
	rest []func(*PullRequest)
	// updatedAt is the pull request's after the write: an answer with a later one is from
	// after it. When GitHub did not say (zero in what records.write is given), it is the last
	// one known before the write. Somebody else's edit may have come between the two, so an
	// answer counts then only if it was asked for after the write, that is after sent.
	updatedAt time.Time
	sent      uint64
	at        time.Time
}

// keep puts the write over a's fields, also over a row of SQLite, which nothing says is from
// after the write. It reports whether an answer may still come that needs it. Each write goes
// by its own updatedAt: what somebody did between two of them is later than the first.
func (w *ownWrite) keep(a *answer, now time.Time) bool {
	if now.Sub(w.at) >= mergeMarkTTL {
		return false
	}
	if a.has&hasState != 0 && a.seq > w.sent && a.pr.UpdatedAt.After(w.updatedAt) {
		// The other groups stay: an older read of those may still be on its way.
		w.state = ""
		if a.has&hasMerge != 0 {
			w.draft = nil
		}
		if a.has&hasRest != 0 {
			w.decision, w.rest = "", nil
		}
		return w.draft != nil || w.decision != "" || w.rest != nil
	}
	if w.state != "" && a.has&hasState != 0 && a.pr.State != w.state {
		a.pr.State, a.pr.MergedAt = w.state, w.mergedAt
	}
	if w.draft != nil && a.has&hasMerge != 0 && a.pr.Draft != *w.draft {
		a.pr.Draft = *w.draft
		if w.mergeState != "" {
			a.pr.MergeStateStatus = w.mergeState
		}
	}
	if a.has&hasRest != 0 {
		if w.decision != "" && a.pr.State == PullRequestOpen {
			a.pr.ReviewDecision = w.decision
		}
		for _, change := range w.rest {
			change(&a.pr)
		}
	}
	return true
}

func latest(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

// shown is the pull request as everything shows it to viewer.
func (r *record) shown(viewer string) PullRequest {
	p := r.pr
	p.Partial, p.Revision = r.rest == told{}, r.revision
	for _, w := range r.wrote {
		if w.updatedAt.After(p.UpdatedAt) {
			p.UpdatedAt = w.updatedAt
		}
	}
	return Shown(p, viewer, r.requested)
}

// unresolved reports whether GitHub is computing p's mergeability, which says nothing.
func unresolved(p PullRequest) bool {
	return p.Mergeable == MergeableUnknown || p.MergeStateStatus == "UNKNOWN"
}

// summaryOnly reports whether p came without the fields of an open pull request: closed
// ones are fetched without their mergeability, review decision, counts and requests.
func summaryOnly(p PullRequest) bool { return p.Mergeable == "" && p.MergeStateStatus == "" }

// uncounted reports whether p has a list of reviews or requests that may have been cut short
// and was not counted: one read before the counts were.
func uncounted(p PullRequest) bool {
	return p.LatestReviewsTotal == nil && len(p.LatestReviews) >= detailNodes ||
		p.ReviewRequestsTotal == nil && len(p.ReviewRequests) >= detailNodes
}

// take puts a into the record. sent is the last request sent by now. doubtful: a differs
// and nobody knows which is newer; refused: a is older than the record.
func (r *record) take(a answer, sent uint64, now time.Time) (worth verdict, doubtful, refused bool) {
	was := r.pr
	raw := fingerprintOf(a.pr)
	var kept []ownWrite
	for _, w := range r.wrote {
		if w.keep(&a, now) {
			kept = append(kept, w)
		}
	}
	r.wrote = kept
	if a.seq > r.doubt {
		r.doubt, r.doubted = 0, copyCurrent // settled by an answer from after it
	}
	insists := false
	switch {
	case a.has&hasState == 0:
		// The checks alone: of a commit, with nothing to say when. They count for the head
		// they are of, in the order of the requests.
		a.pr.UpdatedAt = r.checks.updatedAt
	case a.pr.UpdatedAt.Before(r.state.updatedAt):
		if r.refused == 0 && a.seq > 0 {
			r.refused, r.behind = sent, r.state.updatedAt
		}
		insists = a.seq > max(r.refused, r.rest.seq)
		if insists {
			r.gaveIn = pollsToTrust
		}
		refused = !insists
	case a.pr.UpdatedAt.After(r.behind), a.seq > r.refused && r.gaveIn == 0:
		r.refused, r.gaveIn = 0, 0
	case a.seq > r.refused && a.has&hasRest == 0:
		r.gaveIn--
	}
	from := told{updatedAt: a.pr.UpdatedAt, at: a.at, seq: a.seq, sent: sent}
	order := func(t told) order {
		if insists {
			return newerAnswer
		}
		return t.order(a)
	}
	later := func(t told) bool { return !t.updatedAt.Equal(a.pr.UpdatedAt) }

	// An answer that agrees leaves the group's told as it is: what differs from both is then
	// newer than both, although it may have overlapped with the second.
	if a.has&hasState != 0 {
		same := a.pr.State == r.pr.State && a.pr.HeadSHA == r.pr.HeadSHA
		switch o := order(r.state); {
		case o == newerAnswer && (!same || later(r.state)):
			r.doubt, r.doubted = 0, copyCurrent
			if a.pr.HeadSHA != r.pr.HeadSHA {
				r.pr.Checks, r.checks = CheckRollup{}, told{} // they were the old commit's
				r.rechecks = 0
			}
			r.pr.UpdatedAt, r.pr.State, r.pr.HeadSHA = a.pr.UpdatedAt, a.pr.State, a.pr.HeadSHA
			if !a.pr.MergedAt.IsZero() {
				r.pr.MergedAt = a.pr.MergedAt
			}
			r.state = from
		case o == unknownOrder && !same:
			worth = copyOld
		}
		if r.pr.ID == "" || r.pr.Partial { // what a placeholder has besides
			r.pr.ID, r.pr.Number, r.pr.Repo = a.pr.ID, a.pr.Number, a.pr.Repo
			r.pr.Author, r.pr.IsCrossRepository, r.pr.URL = a.pr.Author, a.pr.IsCrossRepository, a.pr.URL
			r.pr.Partial = true // until it is read
		} else if a.pr.Repo != "" && order(r.state) != olderAnswer {
			r.pr.Repo = a.pr.Repo // the repository may have a new name
		}
	}
	if a.has&hasChecks != 0 && a.pr.HeadSHA == r.pr.HeadSHA {
		same := a.pr.Checks == r.pr.Checks
		switch o := order(r.checks); {
		case o == newerAnswer && (!same || later(r.checks)):
			r.pr.Checks, r.checks = a.pr.Checks, from
		case o == unknownOrder && !same:
			worth = max(worth, copyOldChecks)
		}
	}
	if a.has&hasMerge != 0 {
		worth = max(worth, r.takeMerge(a, order(r.merge), from, was.HeadSHA))
	}
	if a.has&hasRest != 0 {
		if o := order(r.rest); o == newerAnswer || o == unknownOrder && a.seq > r.rest.seq {
			r.takeRest(a.pr)
			r.read, r.rest = raw, from
		}
	}

	if r.baseMoved != 0 && a.seq > r.baseMoved && a.has&hasMerge != 0 && !summaryOnly(a.pr) && !unresolved(a.pr) {
		r.baseLooks--
	}
	if r.pr.State != PullRequestOpen || r.baseLooks <= 0 {
		r.baseMoved, r.baseLooks = 0, 0
	}

	switch {
	case r.pr.State != PullRequestOpen || !unresolved(r.pr):
		r.rechecks = 0
	case a.has&hasRest != 0 && r.rechecks == 0: // also when it was not a poll that read it
		r.rechecks = mergeableRechecks + 1
	}
	if refused {
		return copyOld, false, true
	}
	doubtful = worth != copyCurrent
	if doubtful {
		r.doubt, r.doubted = sent, max(r.doubted, worth)
	}
	if a.seq > 0 && a.seq <= r.doubt {
		worth = max(worth, r.doubted)
	}
	if a.poll {
		if a.has&hasChecks != 0 || r.pr.State != PullRequestOpen {
			r.polledAt = a.at
		}
		if doubtful || was.ID != "" && fingerprintMoved(was, fingerprintOf(r.pr)) {
			r.movedAt = now
		}
	}
	return worth, doubtful, false
}

// takeMerge is take for the draft state and mergeability. wasHead is the head commit that
// the record had before a.
func (r *record) takeMerge(a answer, o order, from told, wasHead string) verdict {
	p := a.pr
	// GitHub drops a mergeability it knew to UNKNOWN while it computes it again. Only a read
	// of the whole pull request shows that; a fast poll would make it flicker.
	silent := summaryOnly(p) ||
		unresolved(p) && !summaryOnly(r.pr) && !unresolved(r.pr) && p.HeadSHA == wasHead &&
			(a.has&hasRest == 0 || o == unknownOrder)
	same := silent || p.Mergeable == r.pr.Mergeable && p.MergeStateStatus == r.pr.MergeStateStatus
	switch {
	case o == olderAnswer:
		return copyCurrent
	case o == unknownOrder && p.Draft != r.pr.Draft:
		return copyOld
	case o == unknownOrder && !same && !unresolved(r.pr):
		return copyOld
	}
	if p.Draft == r.pr.Draft && same && r.merge.updatedAt.Equal(p.UpdatedAt) {
		return copyCurrent
	}
	r.pr.Draft, r.merge = p.Draft, from
	if !silent {
		r.pr.Mergeable, r.pr.MergeStateStatus = p.Mergeable, p.MergeStateStatus
	}
	return copyCurrent
}

// takeRest is take for the fields that only a read of the whole pull request has.
func (r *record) takeRest(p PullRequest) {
	held := r.pr
	r.pr = p
	r.pr.UpdatedAt, r.pr.State, r.pr.HeadSHA, r.pr.Checks = held.UpdatedAt, held.State, held.HeadSHA, held.Checks
	r.pr.Draft, r.pr.Mergeable, r.pr.MergeStateStatus = held.Draft, held.Mergeable, held.MergeStateStatus
	if p.MergedAt.IsZero() && held.State == PullRequestMerged {
		r.pr.MergedAt = held.MergedAt
	}
	if summaryOnly(p) {
		r.pr.ReviewDecision, r.pr.Comments, r.pr.Reviews = held.ReviewDecision, held.Comments, held.Reviews
		r.pr.LatestReviews, r.pr.ReviewCommits, r.pr.ReviewRequests = held.LatestReviews, held.ReviewCommits, held.ReviewRequests
		r.pr.LatestReviewsTotal, r.pr.ReviewRequestsTotal = held.LatestReviewsTotal, held.ReviewRequestsTotal
	}
	r.pr.Partial = false
}

// fingerprintOf is the fingerprint that a poll would have of p.
func fingerprintOf(p PullRequest) prFingerprint {
	return prFingerprint{
		ID: p.ID, Number: p.Number, Repo: p.Repo, UpdatedAt: p.UpdatedAt, State: p.State, HeadSHA: p.HeadSHA,
		Author: p.Author, IsCross: p.IsCrossRepository, HasChecks: true, Checks: p.Checks,
	}
}

// records holds the record of every pull request that a list or a cached detail holds, and
// of others read lately. Its lock is taken last: never take another one under it. The zero
// value is ready to use.
type records struct {
	mu    sync.Mutex
	byID  map[string]*record
	byKey map[fullKey]*record
	used  uint64
	// revision is the last one given. All records share the count, so one that was dropped
	// and comes back, or that takes over another's name, does not start over. It starts at the
	// time in microseconds: a client that knows the pull requests of the daemon's last run
	// sees them grow, since no run gives out one a microsecond.
	revision int64
	// reqSeq is Store.reqSeq (nil counts as nothing sent), now the clock, and canonical the
	// name that GitHub uses now for a repository the store knows by another ("" when it is
	// the same).
	reqSeq    *atomic.Uint64
	now       func() time.Time
	canonical func(slug string) string
	// viewer is whom the pull requests' needs are of (records.view).
	viewer string
}

// observed is what came of an answer.
type observed struct {
	// pr is the pull request as it is shown now; changed says that it was not before.
	pr      PullRequest
	changed bool
	// first: nothing was known of it, so nobody shows it yet.
	first bool
	// merged: it was open, and GitHub says now that it was merged (announceMerged). It is not
	// set for a merge of this store's own.
	merged bool
	// worth is what a detail is worth that came with the answer.
	worth verdict
	// said is the answer's fingerprint with this store's own writes over it, sent the last
	// request sent by now. A cached detail is compared with these (copyState.follow).
	said              prFingerprint
	sent              uint64
	doubtful, refused bool
}

// observe puts a into the record of k and says what came of it. k may be zero: an answer
// names its pull request.
func (rs *records) observe(k fullKey, a answer) observed {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.of(k, a.pr)
	was := r.shown(rs.viewer)
	sent := a.seq
	if rs.reqSeq != nil && a.seq > 0 {
		sent = max(sent, rs.reqSeq.Load())
	}
	now := rs.clock()
	out := observed{sent: sent, first: was.ID == ""}
	out.worth, out.doubtful, out.refused = r.take(a, sent, now)
	out.pr, out.changed = rs.changed(r, was)
	out.merged = a.seq > 0 && was.State == PullRequestOpen && out.pr.State == PullRequestMerged
	if a.poll {
		out.said = fingerprintOf(a.pr)
		out.said.HasChecks = a.has&hasChecks != 0
		for _, w := range r.wrote {
			out.said.State = cmp.Or(w.state, out.said.State)
		}
	}
	return out
}

// write puts a change that this store made into k's record. A read may have overlapped with
// it and told already what came after: that stands.
func (rs *records) write(k fullKey, w ownWrite) observed {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.of(k, PullRequest{Repo: k.slug, Number: k.number})
	was := r.shown(rs.viewer)
	overtaken := func(t told) bool { return !w.updatedAt.IsZero() && t.updatedAt.After(w.updatedAt) }
	if overtaken(r.state) {
		w.state = ""
	}
	if overtaken(r.merge) {
		w.draft = nil
	}
	if overtaken(r.rest) {
		w.decision, w.rest = "", nil
	}
	if w.state != "" {
		r.pr.State, r.pr.MergedAt = w.state, w.mergedAt
		for i := range r.wrote {
			r.wrote[i].state = ""
			if w.state != PullRequestOpen {
				r.wrote[i].draft, r.wrote[i].decision = nil, ""
			}
		}
	}
	if w.draft != nil {
		r.pr.Draft = *w.draft
		if w.mergeState != "" {
			r.pr.MergeStateStatus = w.mergeState
		}
	}
	if w.decision != "" {
		r.pr.ReviewDecision = w.decision
	}
	for _, change := range w.rest {
		change(&r.pr)
	}
	w.at, w.sent = rs.clock(), 0
	if w.updatedAt.IsZero() {
		w.updatedAt = was.UpdatedAt
		if rs.reqSeq != nil {
			w.sent = rs.reqSeq.Load()
		}
	}
	r.wrote = append(r.wrote, w)
	r.movedAt = w.at
	p, changed := rs.changed(r, was)
	return observed{pr: p, changed: changed}
}

// changed is r's pull request as it is shown now, with its next revision if that is not how it
// was shown. Everything that writes to a record ends with it. rs.mu is held.
func (rs *records) changed(r *record, was PullRequest) (PullRequest, bool) {
	p := r.shown(rs.viewer)
	if samePullRequestValue(was, p) {
		return p, false
	}
	if rs.revision == 0 {
		rs.revision = rs.clock().UnixMicro()
	}
	rs.revision++
	r.revision, p.Revision = rs.revision, rs.revision
	return p, true
}

// wroteTo says that this store changed k in a way that only a read can show.
func (rs *records) wroteTo(k fullKey) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	if r := rs.find(k, ""); r != nil {
		r.movedAt = rs.clock()
	}
}

// get is k's pull request as everything shows it; ok is false when nothing is known of it.
func (rs *records) get(k fullKey) (p PullRequest, ok bool) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.find(k, "")
	if r == nil {
		return PullRequest{}, false
	}
	return r.shown(rs.viewer), true
}

// any reports whether is holds for one of the pull requests known.
func (rs *records) any(is func(PullRequest) bool) bool {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	for _, r := range rs.byID {
		if is(r.shown(rs.viewer)) {
			return true
		}
	}
	return false
}

// shown is the pull request p as everything shows it.
func (rs *records) shown(p PullRequest) PullRequest {
	rows := []PullRequest{p}
	rs.fill(&rows)
	return rows[0]
}

// polledSince reports whether a poll that was sent after at has seen k.
func (rs *records) polledSince(k fullKey, at time.Time) bool {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.find(k, "")
	return r != nil && r.polledAt.After(at)
}

// toldSince reports whether GitHub told of k in an answer asked for after at, or a poll sent
// after it saw nothing new.
func (rs *records) toldSince(k fullKey, at time.Time) bool {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.find(k, "")
	return r != nil && (r.polledAt.After(at) || r.state.at.After(at))
}

// followTurn is k's place among the pull requests followed; ok is false when its node id is
// not known.
func (rs *records) followTurn(k fullKey) (t followTurn, ok bool) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.find(k, "")
	if r == nil || r.pr.ID == "" {
		return followTurn{}, false
	}
	return followTurn{id: r.pr.ID, asked: r.asked, told: latest(r.rest.at, r.state.at)}, true
}

// fastAsked is the request of the last fast poll that asked for the pull request id.
func (rs *records) fastAsked(id string) uint64 {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	if r := rs.byID[id]; r != nil {
		return r.fastAsked
	}
	return 0
}

// tookTurn says that GitHub answered the request seq, of the regular or the fast poll, which
// asked for the pull requests ids.
func (rs *records) tookTurn(ids []string, seq uint64, fast bool) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	for _, id := range ids {
		switch r := rs.byID[id]; {
		case r == nil:
		case fast:
			r.fastAsked = seq
		default:
			r.asked = seq
		}
	}
}

// show puts k's fields as they are now into p, which a cached detail has from when it was
// fetched, and returns them. ofHead is false when the record has another head by now. The
// commits, the check runs and the diff of the detail are of p's, and a merge or a review names
// the head that somebody saw them with, so p keeps it then, with all that is of that commit.
func (rs *records) show(k fullKey, p *PullRequest) (now PullRequest, ofHead bool) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.find(k, p.ID)
	if r == nil {
		return *p, true
	}
	was := *p
	now = r.shown(rs.viewer)
	if *p = now; p.HeadSHA == was.HeadSHA {
		return now, true
	}
	p.keepCommit(was)
	return now, false
}

// keepCommit gives p the fields that was has of its head commit. No record was ever like that,
// so p has no revision: whoever orders answers by it takes p for older than the record.
func (p *PullRequest) keepCommit(was PullRequest) {
	p.UpdatedAt, p.HeadSHA, p.BaseSHA, p.Checks = was.UpdatedAt, was.HeadSHA, was.BaseSHA, was.Checks
	p.Mergeable, p.MergeStateStatus = was.Mergeable, was.MergeStateStatus
	p.Additions, p.Deletions, p.ChangedFiles = was.Additions, was.Deletions, was.ChangedFiles
	p.Revision = 0
}

// commits are k's head commit, and its base when that was read with this head: a base may
// move with a push, and a patch of two commits that were never the pull request's at one time
// is of nothing.
func (rs *records) commits(k fullKey) (head, base string) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.find(k, "")
	switch {
	case r == nil:
		return "", ""
	case r.read.HeadSHA != r.pr.HeadSHA:
		return r.pr.HeadSHA, ""
	}
	return r.pr.HeadSHA, r.pr.BaseSHA
}

// vouches reports whether p, from a row of SQLite fetched at at, is what GitHub has: a poll
// since found the same, and nothing moved meanwhile. polledAt is when that poll was sent.
func (rs *records) vouches(k fullKey, p PullRequest, at time.Time) (polledAt time.Time, ok bool) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.find(k, p.ID)
	if r == nil || r.polledAt.IsZero() || r.polledAt.Before(at) || !r.movedAt.Before(at) || fingerprintMoved(p, fingerprintOf(r.pr)) {
		return time.Time{}, false
	}
	return r.polledAt, true
}

// movedSince reports whether p, from a row of SQLite fetched at at, is no longer what is
// known of k.
func (rs *records) movedSince(k fullKey, p PullRequest, at time.Time) bool {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.find(k, p.ID)
	return r != nil && (r.movedAt.After(at) || fingerprintMoved(p, fingerprintOf(r.pr)))
}

// fill puts the pull requests in lists as their records have them now, all at one moment. It
// makes new slices.
func (rs *records) fill(lists ...*[]PullRequest) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	for _, l := range lists {
		if *l == nil {
			continue
		}
		rows := make([]PullRequest, len(*l))
		for i, p := range *l {
			if r := rs.find(fullKey{p.Repo, p.Number}, p.ID); r != nil {
				p = r.shown(rs.viewer)
			}
			rows[i] = p
		}
		*l = rows
	}
}

// needsRead reports whether the poll must read the whole pull request f is of: it was never
// read, or its updatedAt, state or head is another since, or its check rollup state is
// (mergeStateStatus depends on it), or it is open and was read with the summary only, with
// reviews lacking their commits, or with a full list of reviews or requests that was not counted
// (a cache from before they were fetched). With recheck, also
// when GitHub was still computing its mergeability, mergeableRechecks times.
func (rs *records) needsRead(f prFingerprint, recheck bool) bool {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.byID[f.ID]
	switch {
	case r == nil || r.shown(rs.viewer).Partial:
		return true
	case f.UpdatedAt.Before(r.read.UpdatedAt):
		return false // read since
	case !r.read.UpdatedAt.Equal(f.UpdatedAt) || r.read.State != f.State || r.read.HeadSHA != f.HeadSHA:
		return true
	case f.HasChecks && r.read.Checks.State != f.Checks.State:
		return true
	case f.State == PullRequestOpen && (summaryOnly(r.pr) || len(r.pr.LatestReviews) > 0 && !r.pr.ReviewCommits || uncounted(r.pr)):
		return true
	case recheck && r.rechecks > 1:
		r.rechecks--
		return true
	}
	return false
}

// lastRead returns the pull request id as the last read of all of it left it, whose
// updatedAt it has; ok is false when it was never read.
func (rs *records) lastRead(id string) (p PullRequest, ok bool) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.byID[id]
	if r == nil || r.shown(rs.viewer).Partial {
		return PullRequest{}, false
	}
	p = r.pr
	p.UpdatedAt = r.read.UpdatedAt
	return p, true
}

// prune drops the records used longest ago beyond limit, but none of held (node ids).
func (rs *records) prune(limit int, held map[string]bool) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	all := map[*record]bool{}
	for _, r := range rs.byKey {
		all[r] = true
	}
	for _, r := range rs.byID {
		all[r] = true // another repository may have taken its name
	}
	if len(all) <= limit {
		return
	}
	old := slices.Collect(maps.Keys(all))
	slices.SortFunc(old, func(a, b *record) int { return cmp.Compare(a.used, b.used) })
	for _, r := range old {
		if len(all) > limit && !held[r.pr.ID] {
			delete(all, r)
		}
	}
	maps.DeleteFunc(rs.byID, func(_ string, r *record) bool { return !all[r] })
	maps.DeleteFunc(rs.byKey, func(_ fullKey, r *record) bool { return !all[r] })
}

// of returns the record of the pull request p, which was asked for as k, making one if there
// is none. A key follows its pull request: a repository may be renamed, and another may get
// the name. rs.mu is held.
func (rs *records) of(k fullKey, p PullRequest) *record {
	r := rs.find(k, p.ID)
	if r == nil && p.Number > 0 {
		r = rs.find(fullKey{p.Repo, p.Number}, p.ID)
	}
	if r == nil {
		r = &record{}
	}
	if rs.byKey == nil {
		rs.byID, rs.byKey = map[string]*record{}, map[fullKey]*record{}
	}
	if p.ID != "" {
		rs.byID[p.ID] = r
	}
	for _, key := range []fullKey{k, {p.Repo, p.Number}} {
		if key.slug != "" && key.number > 0 {
			rs.byKey[key] = r
		}
	}
	rs.used++
	r.used = rs.used
	return r
}

// find returns the record with the node id, else the one of k, if it is not known to be
// another pull request. rs.mu is held.
func (rs *records) find(k fullKey, id string) *record {
	if r := rs.byID[id]; r != nil && id != "" {
		return r
	}
	r := rs.byKey[k]
	if r == nil && rs.canonical != nil {
		if slug := rs.canonical(k.slug); slug != "" {
			r = rs.byKey[fullKey{slug, k.number}]
		}
	}
	if r == nil || id != "" && r.pr.ID != "" && r.pr.ID != id {
		return nil
	}
	return r
}

func (rs *records) clock() time.Time {
	if rs.now == nil {
		return time.Now()
	}
	return rs.now()
}

// recordRows puts the rows of a list of SQLite that was fetched at at into the records, and
// returns the node ids of those that changed one. slug is the repository of rows that do
// not name theirs.
func (s *Store) recordRows(slug string, rows []PullRequest, at time.Time) (changed map[string]bool) {
	changed = map[string]bool{}
	for _, p := range rows {
		p.Repo = cmp.Or(p.Repo, slug)
		if p.ID != "" && s.records.observe(fullKey{}, rowAnswer(p, at)).changed {
			changed[p.ID] = true
		}
	}
	return changed
}

// ---- cached details --------------------------------------------------------------

// copyState is how a cached detail stands to what polls have told since it was fetched. The
// fields of its pull request are always the record's; this is about the rest of it, which
// only another fetch brings (the body, the check runs, the commits).
type copyState struct {
	// seq is the request that fetched it, 0 for a row of SQLite.
	seq uint64
	// stale: a poll saw a change since.
	stale bool
	// checksStale: only the counts of pending checks moved on the same head, so a refresh of
	// the checks alone makes it current.
	checksStale bool
	// confirmed is when a poll last saw nothing new since it was fetched, but for pending
	// check counts; zero until one does.
	confirmed time.Time
}

// landed is the state of a detail that came with the answer to the request seq.
func landed(seq uint64, o observed) copyState {
	return copyState{seq: seq, stale: o.worth == copyOld, checksStale: o.worth == copyOldChecks}
}

// follow compares a detail, fetched when the pull request was as own has it, with what a
// poll told. It reports whether the detail became older by it.
func (c *copyState) follow(own PullRequest, o observed, now time.Time) bool {
	if c.stale || o.refused || c.seq > o.sent {
		return false
	}
	ticked := pendingCheckCountsOnly(own, o.said)
	if (ticked || !fingerprintMoved(own, o.said) && !c.checksStale) && !o.doubtful &&
		(o.said.HasChecks || own.State != PullRequestOpen) && confirmable(o.pr) {
		c.confirmed = now
	}
	checksOnly := own
	checksOnly.Checks = o.said.Checks
	switch {
	case !fingerprintMoved(own, o.said):
		return false
	case ticked, o.doubtful && !fingerprintMoved(checksOnly, o.said):
		was := c.checksStale
		c.checksStale = true
		return !was
	}
	c.stale, c.checksStale = true, false
	return true
}
