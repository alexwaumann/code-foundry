package gh

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// Jobs run on the worker goroutine (Store.Run). Each request goes through call/callDoc,
// which paces it and applies global effects; the functions here apply per-job effects:
// snapshot, cache, schedule, and bus events.
//
// A poll is:
//
//  1. One fingerprint request (poll_query.go): the viewer, the dashboard searches, every
//     tracked repository's default branch head with check counts, the watched branches'
//     pull requests, the pull requests followed one by one that none of these has
//     (pr_follow.go), and the monthly stats when due.
//  2. Detail requests only for pull requests whose fingerprint moved (new, updatedAt,
//     state, head, or check rollup state changed; mergeability still being computed).
//     Check count changes alone are applied from the fingerprint.
//  3. One request for the failing checks of default branches whose head or failure
//     count changed, only when they have failures.
//  4. REST commit searches when the stats are due: one per month asked for (the
//     current month every StatsInterval, the closed ones every HistoryInterval).
//
// Then the snapshot is updated and events go out only for what changed, plus Polled.
//
// A poll is one job, but it does not hold the worker: before each of its requests, jobs
// someone waits for run first (yield.go). That happens inside call/callDoc and nowhere
// else, so the code between two requests runs unbroken: a fingerprint response and what
// it marks stale are one step, and so are the snapshot update and its events. pollProjects
// comes after them, with requests and yields of its own, then Polled and the schedule.

// isGlobal reports errors handled by a store-wide pause rather than per-job backoff.
func isGlobal(err error) bool {
	return errors.Is(err, ErrNotAuthenticated) || errors.Is(err, ErrRateLimited) || errors.Is(err, ErrNetwork)
}

// mergeableRechecks is how many polls in a row refetch an open pull request whose
// mergeability GitHub is still computing (UNKNOWN): it computes lazily after a push and
// does not bump updatedAt when done.
const mergeableRechecks = 3

// cycleStats counts one poll's requests for the debug log.
type cycleStats struct {
	requests, cost, details int
	// pollDur is the poll request's time (stats included when due; callDoc sets it);
	// statsDur is applyStats' (the REST commit searches); yieldDur is the time spent on
	// the yields waiting jobs ran in, which the poll's dur includes.
	pollDur, statsDur, yieldDur time.Duration
	yields                      int
}

// poll runs one poll. Its error is the fingerprint request's (the parts that follow log
// and record their own errors).
func (s *Store) poll(ctx context.Context) error {
	start := s.opts.Now()
	cfg := s.config()
	s.cycle = cycleStats{}
	s.resolveWatchedHeads(ctx)
	plan, idle := s.planPoll(cfg, start)
	err := s.runPoll(ctx, cfg, &plan, idle)
	if ctx.Err() == nil {
		end := s.opts.Now()
		s.mu.Lock()
		s.lastPoll = end
		next := s.pollNext.Sub(end)
		s.mu.Unlock()
		attrs := append([]any{"requests", s.cycle.requests, "cost", s.cycle.cost, "details", s.cycle.details,
			"dur", end.Sub(start).Round(time.Millisecond).String(), "poll_dur", s.cycle.pollDur.Round(time.Millisecond).String(),
			"yields", s.cycle.yields, "yield_dur", s.cycle.yieldDur.Round(time.Millisecond).String(),
			"tier", s.presence().String(),
			"next_in", max(0, next).Round(time.Second).String()}, plan.summary()...)
		if plan.stats != nil {
			attrs = append(attrs, "stats_dur", s.cycle.statsDur.Round(time.Millisecond).String())
		}
		if err != nil {
			attrs = append(attrs, "err", err)
		}
		s.log.Debug("gh poll", attrs...)
	}
	return err
}

func (s *Store) runPoll(ctx context.Context, cfg Config, plan *pollPlan, idle bool) error {
	data, fpSeq, pollStart, err := s.callPlan(ctx, queryPoll, plan)
	var partial *PartialError
	if err != nil && !errors.As(err, &partial) {
		// GitHub gives up on queries that need >10s of server time. Retry at once with
		// one search per request, then with smaller searches (poll_split.go).
		less := isServerTimeout(err) && s.pollTimedOut(queryPoll, plan)
		return s.pollFailed(ctx, cfg, err, less)
	}
	res, err := decodePoll(plan, data, partial)
	if err != nil {
		return s.pollFailed(ctx, cfg, err, false)
	}
	if partial != nil {
		if e := partial.Unplaced(); e != nil {
			s.log.Warn("gh poll partial errors", "err", e)
		}
	}
	s.applyPoll(ctx, cfg, plan, &res, idle, fpSeq, pollStart)
	return nil
}

// planPoll decides what this poll asks for. The dashboard searches run whenever
// dashboards are enabled, tracked repositories or not (the Pull Requests page is the
// viewer's inbox across GitHub). idle is set when dashboards are off and nothing is
// tracked or watched (only the viewer is fetched, at least every IdleInterval; see
// nextInterval).
func (s *Store) planPoll(cfg Config, now time.Time) (pollPlan, bool) {
	s.mu.Lock()
	tracked := slices.Sorted(maps.Keys(s.tracked))
	headSet := map[branchKey]bool{}
	for k, at := range s.watches {
		if now.Sub(at) > s.opts.BranchWatch {
			delete(s.watches, k)
			continue
		}
		headSet[k] = true
	}
	statsDue := s.opts.StatsInterval > 0 && len(tracked) > 0 && !now.Before(s.statsNext)
	s.pollAgain = false  // what was asked for so far is in this plan
	s.pushAgain = false  // and so are the branches pushed so far
	s.statsAsked = false // and so are the stats (askStatsLocked left them due)
	s.mu.Unlock()
	// Watched pull requests are watched branches without the expiry (pr_watch.go); one
	// whose head is not known yet waits for resolveWatchedHeads.
	keep := map[string][]int{}
	for r, head := range s.watchedPullRequests() {
		if head == "" {
			continue
		}
		headSet[branchKey{r.Slug, head}] = true
		keep[r.Slug] = append(keep[r.Slug], r.Number)
	}
	heads := map[string][]string{}
	for k := range headSet {
		heads[k.slug] = append(heads[k.slug], k.head)
	}

	var plan pollPlan
	if s.opts.SearchAs != "" && s.searchAsID == "" {
		plan.searchAs = s.opts.SearchAs
	}
	if cfg.Dashboards {
		plan.sections = dashboardSections(s.searchLogin(), now)
		for i := range plan.sections {
			if n := s.searchFirst[plan.sections[i].name]; n > 0 {
				plan.sections[i].first = n
			}
		}
	}
	author := s.authorID()
	snap := s.Snapshot()
	var (
		windows      []monthWindow
		closedRepos  []repoPlan
		globalClosed bool
	)
	switch {
	case statsDue && author != "":
		windows = monthWindows(now, statsMonths)
		plan.stats = &statsPlan{all: windows, months: windows[:1], login: s.viewerLogin(), author: author, me: s.searchLogin()}
		globalClosed = closedDue(snap.Dashboard.Stats, windows, now, s.opts.HistoryInterval)
	case statsDue:
		plan.statsDeferred = true
	}
	isTracked := map[string]bool{}
	for _, slug := range tracked {
		isTracked[slug] = true
	}
	slugs := slices.Sorted(maps.Keys(isTracked))
	for slug := range heads {
		if !isTracked[slug] {
			slugs = append(slugs, slug)
		}
	}
	slices.Sort(slugs)
	for _, slug := range slugs {
		slices.Sort(heads[slug])
		slices.Sort(keep[slug])
		rp := repoPlan{slug: slug, defaultBranch: isTracked[slug], branches: heads[slug], keep: keep[slug]}
		if plan.stats != nil && isTracked[slug] {
			rp.months = windows[:1]
			if closedDue(snap.Repos[slug].Activity.Stats, windows, now, s.opts.HistoryInterval) {
				closedRepos = append(closedRepos, repoPlan{slug: slug, months: windows[1:]})
			}
		}
		plan.repos = append(plan.repos, rp)
	}
	if plan.stats != nil {
		plan.closed = closedPlans(plan.stats, globalClosed, closedRepos)
	}
	marked := s.markedIDs(now)
	plan.followed = append(marked, s.followedIDs(&plan, marked, now)...)
	return plan, isIdle(cfg, len(tracked), len(heads)+len(plan.followed))
}

// isIdle: nothing to poll but the viewer (dashboards off, no tracked repository, no
// watched branch, no watched or followed pull request).
func isIdle(cfg Config, tracked, watched int) bool {
	return !cfg.Dashboards && tracked == 0 && watched == 0
}

// nextStatsAt is when the current month's stats are next due after a fetch at t:
// StatsInterval later, or when the next month starts if that is sooner.
func (s *Store) nextStatsAt(t time.Time) time.Time {
	next := t.Add(s.opts.StatsInterval)
	if m := monthWindows(t, 1)[0].next(); m.Before(next) {
		return m
	}
	return next
}

// askStatsLocked makes any poll planned from now on carry the stats. Zero, not now: a
// poll that started a moment ago and plans after this sees them due. One already planned
// read its counts before this, so statsAsked keeps its end from moving them on
// (scheduleStatsLocked). Called with s.mu held.
func (s *Store) askStatsLocked() {
	s.statsNext = time.Time{}
	s.statsAsked = true
}

// scheduleStatsLocked sets when the stats are next due, after a poll carried them,
// unless they were asked for since it planned. Called with s.mu held.
func (s *Store) scheduleStatsLocked(at time.Time) {
	if !s.statsAsked {
		s.statsNext = at
	}
}

// statsDueNow makes the next poll carry the current month's stats (a merge went
// through or was observed). The closed months keep their own schedule.
func (s *Store) statsDueNow(reason string, attrs ...any) {
	if s.opts.StatsInterval < 0 {
		return
	}
	s.mu.Lock()
	s.askStatsLocked()
	s.mu.Unlock()
	s.log.Debug("gh stats due", append([]any{"reason", reason}, attrs...)...)
}

// mergeObserved returns a pull request login authored that is in now's recently merged
// list but not in prev's and merged in the current month (or of unknown merge time).
func mergeObserved(prev, now []PullRequest, login string, month monthWindow) (PullRequest, bool) {
	seen := make(map[string]bool, len(prev))
	for _, p := range prev {
		seen[p.ID] = true
	}
	for _, p := range now {
		if seen[p.ID] || (login != "" && !strings.EqualFold(p.Author, login)) {
			continue
		}
		if p.MergedAt.IsZero() || month.contains(p.MergedAt) {
			return p, true
		}
	}
	return PullRequest{}, false
}

// authorID is the node id commit history is filtered by: the viewer's, or SearchAs's
// (learned by a poll); empty until known.
func (s *Store) authorID() string {
	if s.opts.SearchAs != "" {
		return s.searchAsID
	}
	if v := s.Snapshot().Viewer.Viewer; v != nil {
		return v.ID
	}
	return ""
}

// shrinkSearches halves every search of plan (floor minSearchFirst) for the next polls.
// It reports whether anything shrank.
func (s *Store) shrinkSearches(plan *pollPlan) bool {
	shrunk := false
	for _, sec := range plan.sections {
		if sec.first > minSearchFirst {
			s.searchFirst[sec.name] = max(minSearchFirst, sec.first/2)
			shrunk = true
		}
	}
	if shrunk {
		s.log.Info("gh poll timed out; shrinking searches", "sizes", s.searchFirst)
	}
	return shrunk
}

// pollFailed records a failed poll. retryNow polls again as soon as MinGap allows,
// without counting a failure.
func (s *Store) pollFailed(ctx context.Context, cfg Config, err error, retryNow bool) error {
	if ctx.Err() != nil {
		return err
	}
	now := s.opts.Now()
	s.mu.Lock()
	if s.offline {
		// No failure and no error shown: it stays due, and runs once the network is back.
		s.mu.Unlock()
		s.log.Info("gh poll stopped: the Mac is offline", "err", err)
		return err
	}
	switch {
	case retryNow:
		s.schedulePollLocked(now, now)
	case isGlobal(err) && (s.authBad || now.Before(s.pauseUntil)):
		// Left due: the store-wide pause (or the auth check) holds it. A global error
		// that set neither (a 200 answer without a viewer) backs off below instead of
		// polling again at MinGap.
	default:
		s.pollFailures++
		s.pollAgain, s.pushAgain = false, false // a failing poll is not retried early
		s.pollNext = now.Add(backoff(cfg.PollInterval, s.opts.MaxBackoff, s.pollFailures, s.opts.Rand()))
	}
	s.mu.Unlock()
	s.log.Warn("gh poll failed", "err", err)
	msg := err.Error()
	s.updateSnapshot(func(n *Snapshot) {
		n.Poll.LastError = msg
		n.Dashboard.LastError = msg
	})
	publish(s, s.polled(s.Snapshot().Poll.FetchedAt, msg))
	return err
}

// applyPoll turns a decoded poll into the new state: details for what changed, failing
// checks, stats, then one snapshot update and events for what differs.
func (s *Store) applyPoll(ctx context.Context, cfg Config, plan *pollPlan, res *pollResult, idle bool, fpSeq uint64, pollStart time.Time) {
	s.applyViewer(ctx, res)
	snap := s.Snapshot()
	// The dashboard as the last poll left it, not as it is shown: the baseline of this
	// poll's diffs (pr_lists.go).
	prevDash := s.polledLists.dashboard

	// 1. Pull requests: everything the lists reference, resolved to details.
	known := knownPullRequests(prevDash, &s.branches)
	var fps []prFingerprint
	seen := map[string]bool{}
	add := func(list []prFingerprint) {
		for _, f := range list {
			if !seen[f.ID] {
				seen[f.ID] = true
				fps = append(fps, f)
			}
		}
	}
	for _, sec := range plan.sections {
		add(res.Sections[sec.name].PRs)
	}
	// Only the viewer's own branch PRs are kept, so only they get details (a watched
	// default branch of a busy repository lists other people's PRs), and the watched
	// pull requests whoever wrote them (pr_watch.go).
	login := res.Viewer.Login
	if s.opts.SearchAs != "" {
		login = s.opts.SearchAs
	}
	for _, rp := range plan.repos {
		rr := res.Repos[rp.slug]
		for _, head := range rp.branches {
			if fps, ok := rr.Branches[head]; ok {
				rr.Branches[head] = keepFingerprints(fps, login, rp.keep)
				add(rr.Branches[head])
			}
		}
	}
	add(res.Followed)
	if res.Followed != nil {
		s.records.tookTurn(plan.followed, fpSeq, false)
	}
	_, refused := s.learn(fingerprintAnswers(fps, fpSeq, pollStart)) // the pull requests, by node id
	var need []prFingerprint
	for _, f := range fps {
		if s.records.needsRead(f, true) {
			need = append(need, f)
		}
	}
	fetched, detailErr := s.fetchDetails(ctx, need)
	if ctx.Err() != nil {
		return
	}
	resolveAll := func(list []prFingerprint) []PullRequest {
		return s.polledRows(list, refused, fetched, known)
	}

	// 2. Default branches, with failing checks where they changed.
	now := s.opts.Now()
	cis := map[string]BranchCI{}
	var ciReqs []ciRequest
	for _, rp := range plan.repos {
		if !rp.defaultBranch {
			continue
		}
		ci, fetch := s.nextBranchCI(rp.slug, snap.Repos[rp.slug].Activity.DefaultBranch, res.Repos[rp.slug], now)
		cis[rp.slug] = ci
		if fetch {
			ciReqs = append(ciReqs, ciRequest{slug: rp.slug, sha: ci.SHA})
		}
	}
	s.fetchFailing(ctx, ciReqs, cis)

	// 3. Stats.
	var stats *MonthlyStats
	repoStats := map[string]MonthlyStats{}
	if plan.stats != nil {
		stats = s.applyStats(ctx, cfg, plan, res, snap, repoStats)
	}
	if ctx.Err() != nil {
		return
	}

	// 4. One snapshot update; then events and cache writes for what changed.
	now = s.opts.Now()
	pollErr := ""
	if detailErr != nil {
		pollErr = "pull request details: " + detailErr.Error()
	}
	var dashErrs []string
	failed := map[string]bool{}
	// The lists this poll refreshed, for PullRequestChanged (pr_changes.go): the open
	// dashboards, then the watched branches, then the recently merged search (no
	// rollup in its fingerprints), so a pull request in several is compared as the
	// first holds it.
	var openLists, branchLists, mergedLists []prList
	newDash, elsewhere := prevDash, s.polledLists.elsewhere
	newDash.FetchedAt, newDash.Disabled = now, !cfg.Dashboards
	switch {
	case !cfg.Dashboards:
		newDash.Authored, newDash.ReviewRequested, newDash.Reviewed, newDash.RecentlyMerged = nil, nil, nil, nil
		newDash.AuthoredTotal, newDash.ReviewRequestedTotal, newDash.ReviewedTotal, newDash.RecentlyMergedTotal = 0, 0, 0, 0
		newDash.ReviewedListed, newDash.ReviewedElsewhere, elsewhere = 0, 0, nil
	case len(plan.sections) > 0:
		set := func(name string, list *[]PullRequest, total *int) {
			r := res.Sections[name]
			if r.Err != nil {
				dashErrs = append(dashErrs, name+": "+r.Err.Error())
				failed[name] = true
				return // keep the last good list
			}
			*list, *total = resolveAll(r.PRs), r.Total
		}
		set(sectionAuthored, &newDash.Authored, &newDash.AuthoredTotal)
		set(sectionReview, &newDash.ReviewRequested, &newDash.ReviewRequestedTotal)
		set(sectionReviewed, &newDash.Reviewed, &newDash.ReviewedTotal)
		if res.Sections[sectionReviewed].Err == nil {
			newDash.ReviewedListed = len(newDash.Reviewed)
		}
		set(sectionMerged, &newDash.RecentlyMerged, &newDash.RecentlyMergedTotal)
		requested := map[string]bool{}
		for _, p := range newDash.ReviewRequested {
			requested[p.ID] = true
		}
		listed := elsewhere
		elsewhere = map[string]bool{}
		if res.Sections[sectionReviewed].Err != nil {
			maps.Copy(elsewhere, listed)
		}
		newDash.Reviewed = slices.DeleteFunc(slices.Clone(newDash.Reviewed), func(p PullRequest) bool {
			if requested[p.ID] {
				elsewhere[p.ID] = true
			}
			return requested[p.ID]
		})
		if res.Sections[sectionReviewed].Err == nil {
			newDash.ReviewedElsewhere = newDash.ReviewedListed - len(newDash.Reviewed)
		}
		// A list never polled before (nil: a new install, dashboards turned back on)
		// has no baseline.
		dashList := func(name string, prev, next []PullRequest) prList {
			return prList{prev: prev, next: next, checks: name != sectionMerged, reviewRequested: name == sectionReview,
				baseline: !prevDash.Disabled && prev != nil}
		}
		for _, l := range []struct {
			name       string
			prev, next []PullRequest
		}{
			{sectionAuthored, prevDash.Authored, newDash.Authored},
			{sectionReview, prevDash.ReviewRequested, newDash.ReviewRequested},
			{sectionReviewed, prevDash.Reviewed, newDash.Reviewed},
		} {
			if res.Sections[l.name].Err == nil {
				openLists = append(openLists, dashList(l.name, l.prev, l.next))
			}
		}
		if res.Sections[sectionMerged].Err == nil {
			mergedLists = append(mergedLists, dashList(sectionMerged, prevDash.RecentlyMerged, newDash.RecentlyMerged))
		}
	}
	newDash.LastError = strings.Join(dashErrs, "; ")
	if stats != nil {
		newDash.Stats = *stats
	}
	// A merge of the viewer's this month moves the current month's counts: the next
	// poll brings them (this one already did when it carried stats). The first poll
	// has no previous list to compare with.
	if plan.stats == nil && len(plan.sections) > 0 && res.Sections[sectionMerged].Err == nil &&
		!prevDash.FetchedAt.IsZero() && !prevDash.Disabled {
		if p, ok := mergeObserved(prevDash.RecentlyMerged, newDash.RecentlyMerged, login, monthWindows(now, 1)[0]); ok {
			s.statsDueNow("merge observed", "pr", fmt.Sprintf("%s#%d", p.Repo, p.Number))
		}
	}

	// The branch lists whose rows changed since the last poll, and those that clients see
	// change.
	branchSaves, branchShown := map[branchKey]BranchPullRequests{}, map[branchKey]BranchPullRequests{}
	for _, rp := range plan.repos {
		rr := res.Repos[rp.slug]
		for _, head := range rp.branches {
			k := branchKey{rp.slug, head}
			prev, had := s.branches.get(k)
			st := BranchPullRequests{Slug: rp.slug, HeadRef: head, PullRequests: prev.PullRequests, FetchedAt: prev.FetchedAt}
			if err := cmpErr(rr.Err, rr.BranchErr[head]); err != nil {
				st.LastError = err.Error()
			} else {
				st.PullRequests = resolveAll(rr.Branches[head])
				st.FetchedAt = now
				branchLists = append(branchLists, prList{prev: prev.PullRequests, next: st.PullRequests, slug: rp.slug, head: head,
					checks: true, baseline: had && !prev.FetchedAt.IsZero()})
			}
			shown := !had || prev.FetchedAt.IsZero() || prev.LastError != st.LastError || !slices.EqualFunc(prev.PullRequests, st.PullRequests, sameID)
			s.branches.set(k, st)
			if shown {
				branchShown[k] = st
			}
			if st.LastError == "" && (shown || !samePullRequestsStrictNil(prev.PullRequests, st.PullRequests)) {
				branchSaves[k] = st
			}
		}
	}

	for _, k := range s.branches.dropOpened(now) {
		st, _ := s.branches.get(k)
		branchShown[k] = st
	}

	var repoChanged []string
	dashChanged, needs := s.updateLists(searchedDashboard, func(n *Snapshot, _ viewpoint) {
		s.polledLists.dashboard, s.polledLists.failed, s.polledLists.elsewhere = newDash, failed, elsewhere
		// One that was found on its branch, or by itself, before the searches have it.
		for _, p := range fetched {
			if s.justOpened(p, login, now) {
				s.marks.open(fullKey{strings.ToLower(n.LocalRepo(p.Repo)), p.Number}, p.ID, s.polledLists, now)
			}
		}
		n.Dashboard.FetchedAt, n.Dashboard.LastError = now, newDash.LastError
		if stats != nil {
			n.Dashboard.Stats = *stats
		}
		n.Poll = PollState{FetchedAt: now, LastError: pollErr}
		for slug, ci := range cis {
			r := n.Repos[slug]
			r.Slug = slug
			old := r.Activity
			r.Activity.DefaultBranch = ci
			if st, ok := repoStats[slug]; ok {
				r.Activity.Stats = st
			}
			if !sameBranchCI(old.DefaultBranch, r.Activity.DefaultBranch) || !sameStats(old.Stats, r.Activity.Stats) {
				repoChanged = append(repoChanged, slug)
			}
			n.Repos[slug] = r
		}
		for _, rp := range plan.repos {
			canon := canonicalSlug(rp.slug, res.Repos[rp.slug])
			if r, ok := n.Repos[rp.slug]; ok && canon != nil && r.CanonicalSlug != *canon {
				s.log.Info("gh repository moved", "slug", rp.slug, "now", *canon)
				r.CanonicalSlug = *canon
				n.Repos[rp.slug] = r
				if !slices.Contains(repoChanged, rp.slug) {
					repoChanged = append(repoChanged, rp.slug)
				}
			}
		}
	})
	slices.Sort(repoChanged)

	// All of it at once, for who shows more than one of them.
	var events []bus.Event
	if dashChanged {
		events = append(events, bus.Of(DashboardUpdated{FetchedAt: now}))
	}
	for _, slug := range repoChanged {
		events = append(events, bus.Of(RepoActivityUpdated{Slug: slug, FetchedAt: now}))
	}
	for k, st := range branchShown {
		events = append(events, bus.Of(BranchPullRequestsUpdated{Slug: k.slug, HeadRef: k.head, FetchedAt: st.FetchedAt}))
	}
	events = slices.Concat(events, s.needsMoved(needs, branchShown))
	for _, e := range prChanges(slices.Concat(openLists, branchLists, mergedLists), known, s.appearing, login) {
		e.Shown = s.records.shown(e.PullRequest)
		events = append(events, bus.Of(e))
	}
	s.publish(events...)

	// Stats rows are written whenever stats were fetched: their times schedule them
	// after a restart.
	if stats != nil && stats.LastError == "" {
		if err := s.cache.saveActivity(ctx, activityStats, stats.FetchedAt, *stats); err != nil {
			s.log.Warn("gh cache write failed", "err", err)
		}
	}
	for _, slug := range slices.Sorted(maps.Keys(repoStats)) {
		if st := repoStats[slug]; st.LastError == "" {
			if err := s.cache.saveActivity(ctx, activityRepoStats+slug, st.FetchedAt, st); err != nil {
				s.log.Warn("gh cache write failed", "err", err)
			}
		}
	}
	if !sameDashboard(prevDash, newDash) {
		if err := s.cache.saveActivity(ctx, activityDashboard, now, newDash); err != nil {
			s.log.Warn("gh cache write failed", "err", err)
		}
	}
	for _, slug := range repoChanged {
		a := s.Snapshot().Repos[slug].Activity
		if err := s.cache.saveActivity(ctx, activityDefaultBranch+slug, now, a.DefaultBranch); err != nil {
			s.log.Warn("gh cache write failed", "err", err)
		}
	}
	for k, st := range branchSaves {
		if err := s.cache.saveActivity(ctx, activityBranchKey(k), now, st); err != nil {
			s.log.Warn("gh cache write failed", "err", err)
		}
	}
	if err := s.cache.saveActivity(ctx, activityPoll, now, pollRow{FetchedAt: now}); err != nil {
		s.log.Warn("gh cache write failed", "err", err)
	}
	// The Pull Requests page's project-wide lists: same cycle, own request, only while
	// watched (when dashboards are off or nothing is tracked, clear any cached lists).
	if s.projectsWatched(now) {
		s.pollProjects(ctx, cfg)
	} else if !cfg.Dashboards || len(s.projectSlugs()) == 0 {
		s.setProjects(ctx, ProjectPullRequests{})
	}
	if ctx.Err() != nil {
		return
	}
	s.pruneRecords()
	publish(s, s.polled(now, pollErr))

	interval := nextInterval(cfg, s.presence(), idle, s.opts.IdleInterval)
	if plan.statsDeferred && s.authorID() != "" {
		interval = 0 // the stats waited for the viewer's id, which this poll brought
	}
	s.mu.Lock()
	s.pollFailures = 0
	s.schedulePollLocked(now, now.Add(interval))
	if hotInt := s.hotInterval(); hotInt > 0 {
		s.hotNext = now.Add(hotInt)
	}
	s.mu.Unlock()
}

// applyViewer records the poll's viewer; ViewerUpdated goes out only when it changed.
func (s *Store) applyViewer(ctx context.Context, res *pollResult) {
	if res.SearchAsID != "" {
		s.searchAsID = res.SearchAsID
	}
	v := *res.Viewer
	now := s.opts.Now()
	cur := s.Snapshot().Viewer
	if cur.Viewer == nil || *cur.Viewer != v {
		if err := s.cache.saveViewer(ctx, v, now); err != nil {
			s.log.Warn("gh cache write failed", "err", err)
		}
	}
	s.updateViewer(func(vs *ViewerState) {
		vs.Viewer, vs.Authenticated, vs.FetchedAt, vs.LastError = &v, true, now, ""
	})
}

// canonicalSlug is RepoState.CanonicalSlug for slug from its poll block: the name
// GitHub reports when it differs, "" when it is the same; nil when the block says nothing
// (failed, or no name).
func canonicalSlug(slug string, rr repoResult) *string {
	if rr.Err != nil || rr.NameWithOwner == "" {
		return nil
	}
	canon, err := NormalizeSlug(rr.NameWithOwner)
	if err != nil {
		return nil
	}
	if canon == slug {
		canon = ""
	}
	return &canon
}

// knownPullRequests indexes the pull requests d and the branch lists already hold, by
// node id: the poll's diff baseline. Rebuilding it per poll keeps no second copy of the
// state to drift.
func knownPullRequests(d Dashboard, b *branchStates) map[string]PullRequest {
	out := map[string]PullRequest{}
	eachKnownPullRequest(d, b, func(p PullRequest) { out[p.ID] = p })
	return out
}

// eachKnownPullRequest calls fn on every copy d and the branch lists hold, the branch
// lists last, under their lock.
func eachKnownPullRequest(d Dashboard, b *branchStates, fn func(PullRequest)) {
	addAll := func(prs []PullRequest) {
		for _, p := range prs {
			if p.ID != "" {
				fn(p)
			}
		}
	}
	for _, l := range slices.Backward(dashboardLists(d)) {
		addAll(l)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, st := range b.m {
		addAll(st.PullRequests)
	}
}

// dashboardLists are d's lists, the open ones first.
func dashboardLists(d Dashboard) [][]PullRequest {
	return [][]PullRequest{d.Authored, d.ReviewRequested, d.Reviewed, d.RecentlyMerged}
}

// fetchDetails fetches the pull requests in need, open ones with every field and
// closed ones with the summary, in batches. It returns what it got and the first error
// that stopped it (a 502/504 halves the batch and retries first), and tells clients of the
// ones that are not what was shown. That is after each batch: reads have them from then on,
// and the next request may take seconds.
func (s *Store) fetchDetails(ctx context.Context, need []prFingerprint) (map[string]PullRequest, error) {
	out := map[string]PullRequest{}
	var open, closed []string
	for _, f := range need {
		if f.State == PullRequestOpen {
			open = append(open, f.ID)
		} else {
			closed = append(closed, f.ID)
		}
	}
	for len(open) > 0 || len(closed) > 0 {
		n := s.detailBatch
		o, c := open[:min(n, len(open))], closed[:min(n*closedPerOpen, len(closed))]
		data, seq, at, err := s.callMeta(ctx, queryPullRequestDetails, map[string]any{"open": nonNil(o), "closed": nonNil(c)})
		if err != nil && !isPartial(err) {
			if isServerTimeout(err) && n > minDetailBatch {
				s.detailBatch = max(minDetailBatch, n/2)
				s.log.Info("gh details timed out; shrinking batch", "batch", s.detailBatch)
				continue
			}
			return out, err
		}
		got, err := decodeDetails(data)
		if err != nil {
			return out, err
		}
		var answers []answer
		for id, p := range got {
			out[id] = p
			a := readAnswer(p, seq, at)
			a.poll = true
			answers = append(answers, a)
			s.cycle.details++
		}
		// It may tell more than the fingerprints did: a check that started since is in the counts,
		// and a cached detail without it is old.
		s.learn(answers)
		open, closed = open[len(o):], closed[len(c):]
	}
	return out, nil
}

func nonNil(ids []string) []string {
	if ids == nil {
		return []string{}
	}
	return ids
}

// failingKeyOf identifies the failing-check list a BranchCI holds: it is refetched when
// the head or the failure count moves.
func failingKeyOf(ci BranchCI) string {
	if ci.SHA == "" {
		return ""
	}
	return fmt.Sprintf("%s|%d", ci.SHA, ci.Rollup.Failed)
}

// nextBranchCI computes a tracked repository's default branch CI from the poll. fetch
// is set when its failing checks must be fetched (head or failure count changed).
func (s *Store) nextBranchCI(slug string, prev BranchCI, rr repoResult, now time.Time) (BranchCI, bool) {
	if rr.Err != nil {
		ci := prev
		ci.LastError = rr.Err.Error()
		return ci, false
	}
	fp := rr.DefaultBranch
	if fp == nil { // empty repository
		return BranchCI{FetchedAt: now}, false
	}
	ci := BranchCI{Branch: fp.Branch, SHA: fp.SHA, Headline: fp.Headline, CommittedAt: fp.CommittedAt, Rollup: fp.Rollup, FetchedAt: now}
	key := failingKeyOf(ci)
	switch {
	case ci.Rollup.Failed == 0:
		s.failingKey[slug] = key
		return ci, false
	case s.failingKey[slug] == key:
		ci.Failing = prev.Failing
		return ci, false
	}
	if prev.SHA == ci.SHA {
		ci.Failing = prev.Failing // until the fetch replaces it
	}
	return ci, true
}

// fetchFailing fetches the failing checks of the default branches in reqs (one request
// for all, more pages only when failures are beyond the first 100 checks) into cis.
func (s *Store) fetchFailing(ctx context.Context, reqs []ciRequest, cis map[string]BranchCI) {
	if len(reqs) == 0 {
		return
	}
	doc, vars, err := defaultBranchChecksDoc(reqs)
	if err != nil {
		s.log.Warn("gh default branch checks", "err", err)
		return
	}
	data, err := s.callDoc(ctx, queryDefaultBranchChecks, doc, vars)
	var partial *PartialError
	if err != nil && !errors.As(err, &partial) {
		s.log.Warn("gh default branch checks failed", "err", err)
		return
	}
	pages, errs := decodeDefaultBranchChecks(reqs, data, partial)
	for _, r := range reqs {
		if err := errs[r.slug]; err != nil {
			s.log.Warn("gh default branch checks failed", "slug", r.slug, "err", err)
			continue
		}
		ci, page := cis[r.slug], pages[r.slug]
		failing := failingRuns(page.Runs)
		owner, name := splitSlug(r.slug)
		next := page.Next
		complete := true
		for p := 1; ci.Rollup.Failed > len(failing) && next.HasNextPage && next.EndCursor != ""; p++ {
			if p >= s.opts.MaxPages {
				break
			}
			data, err := s.call(ctx, queryChecks, map[string]any{"owner": owner, "name": name, "ref": ci.SHA, "after": next.EndCursor})
			var cp checksPage
			if err == nil {
				cp, err = decodeChecks(data)
			}
			if err != nil {
				s.log.Warn("gh default branch checks page failed", "slug", r.slug, "err", err)
				complete = false
				break
			}
			failing = append(failing, failingRuns(cp.Runs)...)
			next = cp.Next
		}
		sortRuns(failing)
		ci.Failing = failing
		cis[r.slug] = ci
		if complete {
			s.failingKey[r.slug] = failingKeyOf(ci)
		}
	}
}

// applyStats turns the poll's stats part, the closed-month requests that follow it
// (plan.closed), and the REST commit searches into the global stats, which it returns,
// and per-repository stats, which it adds to repoStats. The months fetched replace the
// held ones; the others stay. A failed closed-month request leaves its months (and
// ClosedAt) as they were, so the next stats poll asks again. A request a pause refused
// is no answer at all: applyStats returns nil and adds nothing, the held counts stay as
// they are, and the stats stay due for the poll after the pause.
func (s *Store) applyStats(ctx context.Context, cfg Config, plan *pollPlan, res *pollResult, snap *Snapshot, repoStats map[string]MonthlyStats) *MonthlyStats {
	sp, st := plan.stats, res.Stats
	start := s.opts.Now()
	defer func() { s.cycle.statsDur = s.opts.Now().Sub(start) }()
	if st == nil || st.Err != nil {
		err := errors.New("no stats in the response")
		if st != nil {
			err = st.Err
		}
		s.mu.Lock()
		s.statsFailures++
		s.scheduleStatsLocked(start.Add(backoff(cfg.PollInterval, s.opts.MaxBackoff, s.statsFailures, s.opts.Rand())))
		s.mu.Unlock()
		s.log.Warn("gh stats failed", "err", err)
		g := snap.Dashboard.Stats
		g.LastError = err.Error()
		return &g
	}
	parts := []statsPart{{plan, res}}
	for _, cp := range plan.closed {
		r, err := s.fetchClosedStats(ctx, cp)
		if err != nil {
			if ctx.Err() != nil || isRefused(err) {
				return nil
			}
			s.log.Warn("gh closed-month stats failed; asked again with the next stats", "repos", len(cp.repos), "global", len(cp.stats.months) > 0, "err", err)
			continue
		}
		parts = append(parts, statsPart{cp, r})
	}

	// Global: every month a part brought, then REST commit counts for them.
	var (
		fresh   []MonthCount
		windows []monthWindow
	)
	for _, p := range parts {
		gs := p.res.Stats
		if gs == nil || gs.Err != nil {
			if p.plan != plan {
				s.log.Warn("gh closed-month stats failed", "err", cmpErr(gs.Err, errors.New("no stats in the response")))
			}
			continue
		}
		for k, w := range p.plan.stats.months {
			c := MonthCount{Month: w.Label, Merged: gs.Merged[k]}
			if gs.HasContrib {
				c.Commits, c.Source = gs.Contrib[k], CommitsFromContributions
			}
			fresh, windows = append(fresh, c), append(windows, w)
		}
	}
	// REST search/commits counts commits by author date in our time zone, which
	// contributionsCollection cannot (it buckets by UTC day). Prefer it when it works;
	// after a failure the remaining months keep the contributions counts.
	if rr, ok := s.opts.Runner.(RESTRunner); ok {
		for k, w := range windows {
			n, err := s.searchCommits(ctx, rr, fmt.Sprintf("author:%s author-date:%s", sp.me, w.searchRange()))
			if isRefused(err) {
				return nil
			}
			if err != nil {
				if ctx.Err() == nil {
					s.log.Warn("gh commit search failed; using contributions", "month", w.Label, "err", err)
				}
				break
			}
			fresh[k].Commits, fresh[k].Source = n, CommitsFromSearch
		}
	}
	fetched := s.opts.Now()
	merge := func(prev MonthlyStats, fresh []MonthCount) MonthlyStats {
		out := MonthlyStats{Months: mergeMonths(sp.all, prev, fresh), FetchedAt: fetched, ClosedAt: prev.ClosedAt}
		for _, c := range fresh {
			if c.Month != sp.all[0].Label {
				out.ClosedAt = fetched
			}
		}
		out.CommitsSource = commitsSource(out.Months)
		return out
	}
	global := merge(snap.Dashboard.Stats, fresh)

	// Per repository: the poll's current month, plus closed months from the requests.
	for _, rp := range plan.repos {
		if len(rp.months) == 0 {
			continue
		}
		prev := snap.Repos[rp.slug].Activity.Stats
		var counts []MonthCount
		var failed error
		for _, p := range parts {
			for _, cr := range p.plan.repos {
				if cr.slug != rp.slug || len(cr.months) == 0 {
					continue
				}
				rr := p.res.Repos[cr.slug]
				if rr.Commits == nil || rr.Merged == nil {
					err := cmpErr(rr.Err, rr.StatsErr, errors.New("no commit history in the response"))
					if p.plan == plan {
						failed = err
					} else {
						s.log.Warn("gh closed-month stats failed", "slug", cr.slug, "err", err)
					}
					continue
				}
				for k, w := range cr.months {
					counts = append(counts, MonthCount{Month: w.Label, Commits: rr.Commits[k], Merged: rr.Merged[k], Source: CommitsFromSearch})
				}
			}
		}
		if failed != nil {
			prev.LastError = failed.Error()
			repoStats[rp.slug] = prev
			continue
		}
		repoStats[rp.slug] = merge(prev, counts)
	}
	s.mu.Lock()
	s.statsFailures = 0
	s.scheduleStatsLocked(s.nextStatsAt(start))
	s.mu.Unlock()
	return &global
}

// statsPart is one stats request: the poll, or a closed-month request.
type statsPart struct {
	plan *pollPlan
	res  *pollResult
}

// fetchClosedStats runs one closed-month stats request.
func (s *Store) fetchClosedStats(ctx context.Context, cp *pollPlan) (*pollResult, error) {
	slugs := make([]string, len(cp.repos))
	for i, r := range cp.repos {
		slugs[i] = r.slug
	}
	s.log.Debug("gh closed-month stats", "global_months", len(cp.stats.months), "repos", slugs)
	data, _, _, err := s.callPlan(ctx, queryPollStats, cp)
	if isServerTimeout(err) && s.pollTimedOut(queryPollStats, cp) {
		// Its counts are searches too: once more, a few per request (poll_split.go).
		data, _, _, err = s.callPlan(ctx, queryPollStats, cp)
	}
	var partial *PartialError
	if err != nil && !errors.As(err, &partial) {
		return nil, err
	}
	res, err := decodePoll(cp, data, partial)
	if err != nil {
		return nil, err
	}
	return &res, nil
}

// searchCommits returns REST search/commits' total_count for q. REST search has its
// own rate limit (30/min), so a rate-limit error here does not pause GraphQL polling;
// only auth and network errors have global effects. A pause does refuse it, like every
// request: a pause may be the network's, and GitHub's secondary limits span both APIs.
func (s *Store) searchCommits(ctx context.Context, rr RESTRunner, q string) (int, error) {
	if err := s.admit(ctx, true); err != nil {
		return 0, err
	}
	start := s.opts.Now()
	s.beginPrimaryRead()
	body, err := rr.REST(ctx, "search/commits", map[string]string{"q": q, "per_page": "1"})
	end := s.opts.Now()
	s.endPrimaryRead(end)
	s.cycle.requests++
	s.log.Debug("gh request", "rest", "search/commits", "q", q, "dur", end.Sub(start).Round(time.Millisecond).String(), "err", err)
	if err != nil {
		if isAuthOrNetwork(err) {
			s.noteResult(ctx, err, nil)
		}
		return 0, err
	}
	return decodeSearchTotal(body)
}

// ---- comparisons ---------------------------------------------------------------

// sameJSON compares two values by their JSON encoding. Hot-path comparisons use the
// typed helpers in equal.go.
func sameJSON(a, b any) bool {
	x, err1 := json.Marshal(a)
	y, err2 := json.Marshal(b)
	return err1 == nil && err2 == nil && string(x) == string(y)
}

// ---- auth ----------------------------------------------------------------------

// checkAuth runs while gh is known to be unauthenticated. Runner.AuthStatus asks gh for
// its token again and validates it with one REST call (GET /user); on success, polling
// resumes and the next GraphQL success clears the auth state.
func (s *Store) checkAuth(ctx context.Context) {
	if err := s.admit(ctx, true); err != nil {
		return
	}
	st, err := s.opts.Runner.AuthStatus(ctx)
	s.recordLastEnd(s.opts.Now())
	if ctx.Err() != nil {
		return
	}
	now := s.opts.Now()
	s.mu.Lock()
	if err == nil && st.LoggedIn {
		// Resume polling. authFailures is kept so that a token REST accepts but GraphQL
		// rejects keeps backing off instead of looping at AuthRetry.
		s.authBad = false
		s.pollNext = now
		s.mu.Unlock()
		s.log.Info("gh authenticated again; resuming", "login", st.Login)
		return
	}
	s.authFailures++
	s.authNext = now.Add(s.authBackoffLocked())
	s.mu.Unlock()
	msg := ErrNotAuthenticated.Error()
	switch {
	case err != nil:
		msg = err.Error()
	case st.Error != "":
		msg += ": " + st.Error
	}
	s.updateViewer(func(vs *ViewerState) { vs.Authenticated, vs.LastError = false, msg })
}

// ---- on-demand reads -----------------------------------------------------------

// fetchPullRequest fetches a pull request with the checks on its head commit. The first
// page names the head and every later one is read from that commit (restOfChecks), so a
// push meanwhile never mixes two commits' checks. A later page that fails fails the fetch
// and stores nothing: the copy held before stays. The pull request itself comes back
// beside the error, for a caller that asks only about that.
func (s *Store) fetchPullRequest(ctx context.Context, slug string, number int) (PullRequestDetail, error) {
	owner, name := splitSlug(slug)
	data, fetchSeq, _, err := s.callMeta(ctx, queryPullRequest, map[string]any{"owner": owner, "name": name, "number": number})
	if isPartial(err) {
		// A failure still, beside what came back: a nested "not found" with the pull
		// request in the answer does not mean the pull request is gone.
		p, _, _ := decodePullRequest(data)
		return PullRequestDetail{PullRequest: p}, err
	}
	if err != nil {
		return PullRequestDetail{}, err
	}
	pr, page, err := decodePullRequest(data)
	if err != nil {
		return PullRequestDetail{}, err
	}
	runs, truncated, err := s.restOfChecks(ctx, slug, page)
	if err != nil {
		return PullRequestDetail{PullRequest: pr}, err
	}
	sortRuns(runs)
	d := PullRequestDetail{PullRequest: pr, Checks: runs, ChecksTruncated: truncated, FetchedAt: s.opts.Now()}
	k := fullKey{slug, number}
	o, current := s.prDetails.land(k, d, fetchSeq)
	rows, events := s.landRows(k, checksCopy{head: pr.HeadSHA, rollup: page.Rollup, runs: runs, truncated: truncated, at: d.FetchedAt, seq: fetchSeq}, false)
	s.show(fullKey{}, o, events...)
	// The rows of the pull request as it is shown now: these, or those that won over them.
	d = rows.detail(o.pr)
	if !current {
		return d, nil // a row says nothing of its order, so it would be read as current
	}
	if err := s.cache.saveDetail(ctx, slug, d); err != nil {
		s.log.Warn("gh cache write failed", "err", err)
	}
	return d, nil
}

// restOfChecks returns first's checks with those of the pages after it, all on the commit
// first is of. A cap, missing cursor or failure leaves the verified prefix and truncated
// set. Full detail can display that prefix with a warning. The lightweight read discards
// it on error, so it can serve the previous cached answer instead.
func (s *Store) restOfChecks(ctx context.Context, slug string, first checksPage) (runs []CheckRun, truncated bool, err error) {
	owner, name := splitSlug(slug)
	runs, next := first.Runs, first.Next
	for p := 1; next.HasNextPage && next.EndCursor != "" && p < s.opts.MaxPages; p++ {
		data, err := s.call(ctx, queryChecks, map[string]any{"owner": owner, "name": name, "ref": first.SHA, "after": next.EndCursor})
		var page checksPage
		if err == nil {
			page, err = decodeChecks(data)
		}
		switch {
		case errors.Is(err, ErrNotFound):
			// The commit is gone, not the pull request, which ErrNotFound would say.
			return runs, true, fmt.Errorf("checks after the first %d: %v", len(runs), err)
		case err != nil:
			return runs, true, fmt.Errorf("checks after the first %d: %w", len(runs), err)
		case page.SHA != first.SHA:
			return runs, true, fmt.Errorf("checks after the first %d are on commit %s, want %s", len(runs), page.SHA, first.SHA)
		case page.Rollup == CheckRollup{}:
			return runs, true, fmt.Errorf("checks after the first %d: GitHub answered without them", len(runs))
		}
		runs, next = append(runs, page.Runs...), page.Next
	}
	return runs, next.HasNextPage, nil
}

// ---- snapshot ------------------------------------------------------------------

// updateSnapshot applies fn to a copy of the snapshot and publishes it.
func (s *Store) updateSnapshot(fn func(*Snapshot)) {
	s.snapMu.Lock()
	defer s.snapMu.Unlock()
	n := s.snap.Load().clone()
	fn(n)
	s.snap.Store(n)
}

// updateRepo applies fn to a copy of slug's state and publishes a new snapshot.
func (s *Store) updateRepo(slug string, fn func(*RepoState)) RepoState {
	var r RepoState
	s.updateSnapshot(func(n *Snapshot) {
		r = n.Repos[slug]
		r.Slug = slug
		fn(&r)
		n.Repos[slug] = r
	})
	return r
}

// updateViewer applies fn to a copy of the viewer state, publishes a new snapshot, and
// announces it when anything but FetchedAt changed.
func (s *Store) updateViewer(fn func(*ViewerState)) {
	var before, after ViewerState
	s.updateSnapshot(func(n *Snapshot) {
		before = n.Viewer
		fn(&n.Viewer)
		after = n.Viewer
	})
	sameViewer := (before.Viewer == nil) == (after.Viewer == nil) && (before.Viewer == nil || *before.Viewer == *after.Viewer)
	if sameViewer && before.Authenticated == after.Authenticated && before.LastError == after.LastError {
		return
	}
	publish(s, ViewerUpdated{FetchedAt: after.FetchedAt})
}

func (s *Store) setAuthenticated(ok bool, msg string) {
	s.updateViewer(func(vs *ViewerState) {
		vs.Authenticated = ok
		if msg != "" || ok {
			vs.LastError = msg
		}
	})
}
