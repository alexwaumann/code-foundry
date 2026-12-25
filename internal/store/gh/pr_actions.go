package gh

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
)

// The detail panel's actions: the reviewer picker and revert (merge: pr_merge.go). Each is one request on
// the store's worker, so pacing, the rate-limit pauses, and the auth state apply as to
// every other request. Mutations are never retried.

// Query names of the detail panel's documents (queries/).
const (
	queryPullRequestFull    = "pull_request_full"
	queryReviewerCandidates = "reviewer_candidates"
	queryRevertPullRequest  = "revert_pull_request"
)

// restRequestedReviewers is the REST path that requests (POST) and withdraws (DELETE)
// reviews: owner, name, number.
const restRequestedReviewers = "repos/%s/%s/pulls/%d/requested_reviewers"

var (
	// GitHub logins: alphanumerics and hyphens, up to 39; apps end in "[bot]". Enterprise
	// managed users carry an "_shortcode" suffix, so underscores are allowed too.
	reviewerLoginRE = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})(?:\[bot\])?$`)
	teamSlugRE      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`)
)

// ReviewerCandidates implements Service. An empty (or blank) query skips the search:
// only the pending requests come back. For repositories whose assignable user list fits
// in one page (!hasNextPage), subsequent non-empty search keystrokes filter locally
// from the in-memory cache with zero GitHub requests.
func (s *Store) ReviewerCandidates(ctx context.Context, slug string, number int, query string) (ReviewerCandidates, error) {
	k, err := fullKeyOf(slug, number)
	if err != nil {
		return ReviewerCandidates{}, err
	}
	query = strings.TrimSpace(query)
	now := s.opts.Now()
	if query == "" {
		// What a write of this store just left needs no request.
		if requested, ok := s.reviewers.written(k, now); ok {
			return ReviewerCandidates{Candidates: requested}, nil
		}
	} else {
		if repoUsers, repoTruncated, repoCached := s.reviewers.repo(k.slug, now); repoCached && !repoTruncated {
			if author, requested, prOK := s.reviewers.pr(k, now); prOK {
				return localReviewerCandidates(author, requested, repoUsers, query), nil
			}
		}
	}
	owner, name := splitSlug(k.slug)
	return submitRead(ctx, s, "candidates|"+k.String()+"|"+query, func(ctx context.Context) (ReviewerCandidates, error) {
		now := s.opts.Now()
		if query == "" {
			// A write that was ahead in the queue has left it since. GitHub's answer would take its
			// place, and whoever reads next, as a page that waits for that write, would have to ask too.
			if requested, ok := s.reviewers.written(k, now); ok {
				return ReviewerCandidates{Candidates: requested}, nil
			}
		}
		repoUsers, repoTruncated, repoCached := s.reviewers.repo(k.slug, now)
		if query != "" && repoCached && !repoTruncated {
			if author, requested, prOK := s.reviewers.pr(k, now); prOK {
				return localReviewerCandidates(author, requested, repoUsers, query), nil
			}
		}
		fetchAll := !repoCached
		doSearch := query != "" && (!repoCached || repoTruncated)
		gen := s.reviewers.prGeneration(k)
		vars := reviewerCandidatesVarsWith(owner, name, k.number, query, fetchAll, doSearch)
		data, err := s.call(ctx, queryReviewerCandidates, vars)
		if err != nil && !isPartial(err) {
			return ReviewerCandidates{}, err
		}
		dec, err := decodeReviewerCandidatesFull(data, reviewerSearchTokens(query))
		if err != nil {
			return ReviewerCandidates{}, err
		}
		fetchedAt := s.opts.Now()
		if dec.hasAll {
			s.reviewers.putRepo(k.slug, dec.allUsers, dec.allTruncated, fetchedAt)
			repoUsers, repoTruncated, repoCached = dec.allUsers, dec.allTruncated, true
		}
		s.reviewers.putPR(k, gen, dec.author, dec.requested, dec.result.Candidates, fetchedAt)
		if query != "" && !doSearch && repoCached && !repoTruncated {
			return localReviewerCandidates(dec.author, dec.requested, repoUsers, query), nil
		}
		return dec.result, nil
	})
}

// SetReviewRequest implements Service. It returns the pending requests afterwards
// (logins and "org/team"). GitHub answers a request it ignored (someone without access
// to the repository) like one it took, so the pending requests it returns must list the
// reviewer afterwards, or no longer list them after a withdraw; otherwise the call
// fails with ErrFailedPrecondition. Bots are not checked: GitHub lists them under
// another login (copilot-pull-request-reviewer[bot] comes back as Copilot).
func (s *Store) SetReviewRequest(ctx context.Context, slug string, number int, r ReviewRequest) ([]string, error) {
	k, err := fullKeyOf(slug, number)
	if err != nil {
		return nil, err
	}
	rw, ok := s.opts.Runner.(RESTWriter)
	if !ok {
		return nil, errors.New("gh: the runner cannot send REST writes")
	}
	owner, name := splitSlug(k.slug)
	login := strings.TrimSpace(r.Login)
	body := map[string][]string{"reviewers": {}, "team_reviewers": {}}
	kind := r.Kind
	switch kind {
	case ReviewerTeam:
		if _, team, ok := strings.Cut(login, "/"); ok {
			login = team
		}
		if !teamSlugRE.MatchString(login) {
			return nil, fmt.Errorf("%w: team %q", ErrInvalidArgument, r.Login)
		}
		body["team_reviewers"] = []string{login}
	case ReviewerUser, "":
		kind = ReviewerUser
		if !reviewerLoginRE.MatchString(login) {
			return nil, fmt.Errorf("%w: login %q", ErrInvalidArgument, r.Login)
		}
		body["reviewers"] = []string{login}
	default:
		return nil, fmt.Errorf("%w: reviewer kind %q", ErrInvalidArgument, r.Kind)
	}
	method := http.MethodPost
	if !r.Requested {
		method = http.MethodDelete
	}
	path := fmt.Sprintf(restRequestedReviewers, owner, name, k.number)
	id := fmt.Sprintf("review|%s|%s|%s|%t", k, kind, strings.ToLower(login), r.Requested)
	requested, err := submitFunc(ctx, s, id, func(ctx context.Context) ([]string, error) {
		res, err := s.restWrite(ctx, rw, method, path, body)
		if err != nil {
			if outcomeUnknown(err) {
				s.unsure(ctx, k)
			}
			return nil, err
		}
		det, err := decodeRequestedReviewersDetail(res, owner)
		if err != nil {
			s.unsure(ctx, k)
			return nil, fmt.Errorf("pull request #%d: GitHub accepted the review request, but its answer could not be read: %w", k.number, err)
		}
		if err := checkReviewRequest(det.Pending, kind, login, r.Requested); err != nil {
			return nil, err
		}
		s.reviewers.wrote(k, det.Reviewers, s.opts.Now(), det.UpdatedAt)
		s.confirm(ctx, k, confirmed{
			own: ownWrite{updatedAt: det.UpdatedAt, rest: []func(*PullRequest){func(p *PullRequest) {
				// GitHub's answer has every request, so a count that is known is theirs.
				p.ReviewRequests = slices.Clone(det.Pending)
				if p.ReviewRequestsTotal != nil {
					p.ReviewRequestsTotal = new(len(det.Pending))
				}
			}}},
			detail: func(d *FullPullRequest) { patchReviewRequests(d, det) },
			lists:  requestLists,
		})
		return det.Pending, nil
	})
	if err != nil {
		return nil, err
	}
	s.log.Info("gh review request set", "pr", k.String(), "kind", kind, "login", login, "requested", r.Requested)
	return requested, nil
}

// patchReviewRequests updates d's reviewers from a REST requested_reviewers response without
// changing the slices it has.
func patchReviewRequests(d *FullPullRequest, det requestedReviewersOutcome) {
	pending := make(map[string]Reviewer, len(det.Reviewers))
	for _, r := range det.Reviewers {
		pending[strings.ToLower(r.Login)] = r
	}
	revs := make([]Reviewer, 0, len(d.Reviewers)+len(det.Reviewers))
	for _, existing := range d.Reviewers {
		key := strings.ToLower(existing.Login)
		if p, ok := pending[key]; ok {
			existing.Requested = true
			if existing.AvatarURL == "" && p.AvatarURL != "" {
				existing.AvatarURL = p.AvatarURL
			}
			revs = append(revs, existing)
			delete(pending, key)
		} else if existing.State != "" {
			existing.Requested = false
			revs = append(revs, existing)
		}
	}
	for _, r := range det.Reviewers {
		key := strings.ToLower(r.Login)
		if _, left := pending[key]; left {
			revs = append(revs, r)
			delete(pending, key)
		}
	}
	sortReviewers(revs)
	d.Reviewers = revs
}

// checkReviewRequest reports whether GitHub's pending requests after a write (logins
// and "org/team") agree with it: login (a team's slug for ReviewerTeam) is listed when
// requested, and absent when withdrawn. Logins compare case-insensitively.
func checkReviewRequest(pending []string, kind ReviewerKind, login string, requested bool) error {
	if kind == ReviewerUser && strings.HasSuffix(login, "[bot]") {
		return nil
	}
	listed := slices.ContainsFunc(pending, func(p string) bool {
		org, team, isTeam := strings.Cut(p, "/")
		if kind == ReviewerTeam {
			return isTeam && strings.EqualFold(team, login)
		}
		return !isTeam && strings.EqualFold(org, login)
	})
	who := login
	if kind == ReviewerTeam {
		who = "team " + login
	}
	switch {
	case requested && !listed:
		return fmt.Errorf("%w: GitHub did not add %s as a reviewer (they may lack access to the repository)", ErrFailedPrecondition, who)
	case !requested && listed:
		return fmt.Errorf("%w: GitHub still lists %s as a requested reviewer", ErrFailedPrecondition, who)
	}
	return nil
}

// RevertPullRequest implements Service. The pull request must be merged; its node id
// comes from the detail (cached, or fetched). Within writeMemoTTL of a revert, another
// call returns the first's outcome instead of sending the mutation again: the pull
// request it opened or, when GitHub did not answer, the error saying it may have
// opened one.
func (s *Store) RevertPullRequest(ctx context.Context, slug string, number int) (RevertResult, error) {
	k, err := fullKeyOf(slug, number)
	if err != nil {
		return RevertResult{}, err
	}
	if m, ok := s.full.reverts.recent(k, s.opts.Now()); ok {
		return m.res, m.err
	}
	var nodeID string
	if e, ok := s.full.entry(k); ok && e.d.PullRequest.State == PullRequestMerged && e.d.PullRequest.ID != "" {
		nodeID = e.d.PullRequest.ID
	} else if !ok {
		if p, has := s.records.get(k); has && p.State == PullRequestMerged && p.ID != "" {
			nodeID = p.ID
		}
	}
	if nodeID == "" {
		d, err := s.currentFull(ctx, k)
		if err != nil {
			return RevertResult{}, err
		}
		if d.PullRequest.State != PullRequestMerged {
			// Merged is final, so only a pull request not yet merged is worth a fresh look,
			// and that look must succeed: the cached copy cannot confirm anything.
			if d, err = s.fetchFullJob(ctx, k); err != nil {
				return RevertResult{}, fmt.Errorf("pull request #%d: cannot confirm it is merged: %w", k.number, err)
			}
		}
		switch {
		case d.PullRequest.State != PullRequestMerged:
			return RevertResult{}, fmt.Errorf("%w: pull request #%d is %s, not merged", ErrFailedPrecondition, k.number,
				strings.ToLower(string(d.PullRequest.State)))
		case d.PullRequest.ID == "":
			return RevertResult{}, fmt.Errorf("pull request #%d: no node id", k.number)
		}
		nodeID = d.PullRequest.ID
	}
	res, err := submitFunc(ctx, s, "revert|"+k.String(), func(ctx context.Context) (RevertResult, error) {
		// The worker is serial, so a concurrent second revert sees the first's memo.
		if m, ok := s.full.reverts.recent(k, s.opts.Now()); ok {
			return m.res, m.err
		}
		data, seq, at, err := s.callMeta(ctx, queryRevertPullRequest, map[string]any{"id": nodeID})
		var pe *PartialError
		switch {
		case errors.As(err, &pe) && revertOpened(data, pe):
			// It failed at a field of the new pull request, so there is one.
		case errors.As(err, &pe):
			// GitHub refused the mutation (FORBIDDEN, UNPROCESSABLE): nothing was opened.
			return RevertResult{}, pe.Unwrap()
		case outcomeUnknown(err):
			now := s.opts.Now()
			err = fmt.Errorf("pull request #%d: GitHub did not confirm the revert, and it may have opened one; "+
				"check GitHub before trying again (until %s a retry returns this error): %w",
				k.number, tryAgainAt(now), err)
			s.full.reverts.remember(k, writeMemo[RevertResult]{err: err, at: now})
			s.unsure(ctx, k)
			return RevertResult{}, err
		case err != nil:
			return RevertResult{}, err
		}
		r, opened, err := decodeRevert(data)
		now := s.opts.Now()
		if err != nil {
			// GitHub took it, so it is not sent again: that would open a second one.
			err = fmt.Errorf("pull request #%d: GitHub accepted the revert, but its answer could not be read; "+
				"check GitHub before trying again (until %s a retry returns this error): %w", k.number, tryAgainAt(now), err)
		}
		s.full.reverts.remember(k, writeMemo[RevertResult]{res: r, err: err, at: now})
		if opened.ID != "" {
			// It is in the lists from here on (pr_opened.go).
			s.show(fullKey{}, s.records.observe(fullKey{k.slug, opened.Number}, readAnswer(opened, seq, at)))
		}
		// Only a read of k can show that it has a revert. The poll brings the new one too, if
		// the answer did not have it.
		s.unsure(ctx, k)
		return r, err
	})
	if err != nil {
		return RevertResult{}, err
	}
	s.log.Info("gh pull request reverted", "pr", k.String(), "revert", res.Number)
	return res, nil
}

// outcomeUnknown reports whether a failed mutation may still have run: GitHub timed out
// (502/504) or the connection failed after the request may have left.
func outcomeUnknown(err error) bool {
	if isRefused(err) {
		return false
	}
	return errors.Is(err, ErrServerTimeout) || errors.Is(err, ErrNetwork) || errors.Is(err, context.DeadlineExceeded)
}

// restWrite sends one paced REST write and applies its global effects (auth state,
// rate-limit and network pauses), like callDoc does for GraphQL.
func (s *Store) restWrite(ctx context.Context, rw RESTWriter, method, path string, body any) (json.RawMessage, error) {
	if err := s.admit(ctx, false); err != nil {
		return nil, err
	}
	start := s.opts.Now()
	res, err := rw.RESTWrite(ctx, method, path, body)
	end := s.opts.Now()
	s.recordLastEnd(end)
	s.log.Debug("gh request", "rest", method+" "+path, "dur", end.Sub(start).Round(time.Millisecond).String(), "err", err)
	s.noteResult(ctx, err, nil)
	return res, err
}
