package gh

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/refuse"
)

// Merging from the detail panel (MergePullRequest): one GraphQL mutation guarded by the
// head commit the store last fetched, then optionally a REST delete of the head branch.
// Both are paced requests in one job on the store's worker, which finishes the merge
// even when the caller has gone; neither is ever retried.

const queryMergePullRequest = "merge_pull_request"

// restGitRef is the REST path of a branch ref: owner, name, branch (escaped per path
// segment).
const restGitRef = "repos/%s/%s/git/refs/heads/%s"

// branchDeleteTimeout bounds the branch delete after a merge, and what comes before it
// (moveStacked). Both run even when the caller has gone (the merge happened, and the user
// asked for the delete).
const branchDeleteTimeout = 30 * time.Second

// MergePullRequest implements Service. The pull request must be open and not a draft,
// and the method allowed by the repository; the cached detail (refetched once before
// refusing) supplies the node id and the head commit GitHub must still have. With
// r.ExpectedHeadSHA (the head the client showed) the merge is refused unless the head
// is still that commit, so a detail refetched since cannot slip unseen commits in.
// Merges of one pull request run one at a time; within writeMemoTTL of a merge,
// another call returns the first's outcome instead of sending the mutation again, also
// when it arrives while that merge is still in flight.
func (s *Store) MergePullRequest(ctx context.Context, slug string, number int, r MergeRequest) (MergeResult, error) {
	k, err := fullKeyOf(slug, number)
	if err != nil {
		return MergeResult{}, err
	}
	switch r.Method {
	case MergeCommit, MergeSquash, MergeRebase:
	default:
		return MergeResult{}, fmt.Errorf("%w: merge method %q", ErrInvalidArgument, r.Method)
	}
	if r.ExpectedHeadSHA != "" && !IsCommitSHA(r.ExpectedHeadSHA) {
		return MergeResult{}, fmt.Errorf("%w: expected head %q is not a full commit SHA", ErrInvalidArgument, r.ExpectedHeadSHA)
	}
	unlock, err := s.full.mergeLocks.lock(ctx, k)
	if err != nil {
		return MergeResult{}, err
	}
	defer unlock()
	if m, ok, err := s.recentMerge(ctx, k); err != nil || ok {
		return repeatMerge(m, r, err)
	}
	var d FullPullRequest
	if _, hasFull := s.full.entry(k); !hasFull {
		if p, ok := s.records.get(k); ok && !p.Partial && p.ID != "" && p.HeadSHA != "" {
			cand := FullPullRequest{
				PullRequest:   p,
				DefaultBranch: s.Snapshot().Repos[k.slug].Activity.DefaultBranch.Branch,
			}
			freshPoll := s.records.polledSince(k, s.opts.Now().Add(-s.config().PollInterval))
			if (r.ExpectedHeadSHA != "" || freshPoll) && mergeRefusal(&cand, r.Method) == "" && !headDiffers(&cand, r) && (!r.DeleteBranch || cand.DefaultBranch != "") {
				d = cand
			}
		}
	}
	if d.PullRequest.ID == "" {
		d, err = s.currentFull(ctx, k)
		if err != nil {
			return MergeResult{}, err
		}
	}
	if mergeRefusal(&d, r.Method) != "" || headDiffers(&d, r) || (r.DeleteBranch && d.DefaultBranch == "") {
		// The cached copy may be behind (marked ready, reopened, settings changed,
		// pushed to, a row cached before the default branch was fetched): only a fresh
		// look may refuse, and it must succeed.
		d, err = s.fetchFullJob(ctx, k)
		// The fetch ran on the worker after any merge of k that was in flight: one that
		// landed meanwhile answers, not the merged state it left.
		if m, ok, err := s.recentMerge(ctx, k); err != nil || ok {
			return repeatMerge(m, r, err)
		}
		if err != nil {
			return MergeResult{}, fmt.Errorf("pull request #%d: cannot confirm it can be merged: %w", k.number, err)
		}
	}
	if why := mergeRefusal(&d, r.Method); why != "" {
		if d.Mergeability().Blocker == BlockerBlocked {
			// Required checks may still be running, or a review may come: it may pass.
			return MergeResult{}, refuse.Passing("%w: pull request #%d: %s", ErrFailedPrecondition, k.number, why)
		}
		return MergeResult{}, fmt.Errorf("%w: pull request #%d: %s", ErrFailedPrecondition, k.number, why)
	}
	pr := d.PullRequest
	if pr.ID == "" || pr.HeadSHA == "" {
		return MergeResult{}, fmt.Errorf("pull request #%d: no node id or head commit", k.number)
	}
	head := pr.HeadSHA
	if r.ExpectedHeadSHA != "" {
		if headDiffers(&d, r) {
			// The client shows other commits than GitHub has: it must re-read first.
			s.invalidateFull(ctx, k)
			return MergeResult{}, refuse.Changed("%w: pull request #%d has new commits since it was shown (head %s, shown %s), so %s; look at them before you %s",
				ErrFailedPrecondition, k.number, short(pr.HeadSHA), short(r.ExpectedHeadSHA), mergeSaid.notDone, mergeSaid.do)
		}
		head = r.ExpectedHeadSHA
	}
	return submitFunc(ctx, s, "merge|"+k.String(), func(ctx context.Context) (MergeResult, error) {
		// A merge of k that was in flight when this call looked (its caller had left) has
		// finished on the worker by now: share its outcome instead of sending a second.
		if m, ok, err := s.recentMerge(ctx, k); err != nil || ok {
			return repeatMerge(m, r, err)
		}
		data, err := s.call(ctx, queryMergePullRequest, map[string]any{"id": pr.ID, "method": string(r.Method), "head": head})
		var pe *PartialError
		switch {
		case errors.As(err, &pe):
			// GitHub refused the merge (conflicts, protection, head moved): nothing merged.
			err = mergeRefused(k, &pr, pe, mergeSaid)
		case outcomeUnknown(err):
			now := s.opts.Now()
			err = fmt.Errorf("pull request #%d: GitHub did not confirm the merge, and it may have merged; "+
				"check GitHub before trying again (until %s a retry returns this error): %w",
				k.number, tryAgainAt(now), err)
			s.full.merges.remember(k, writeMemo[mergeMemo]{err: err, at: now})
			// It may have merged: clients re-read. On the worker, as a caller that left
			// is not there to do it.
			s.unsure(ctx, k)
			return MergeResult{}, err
		}
		if err != nil {
			if errors.Is(err, ErrFailedPrecondition) {
				// GitHub knows a state the cache does not: let clients re-read.
				s.invalidateFull(ctx, k)
			}
			return MergeResult{}, err
		}
		o, err := decodeMerge(data)
		if err != nil {
			// GitHub took it, so it is not sent again, and what came of it has to be read.
			now := s.opts.Now()
			err = fmt.Errorf("pull request #%d: GitHub accepted the merge, but its answer could not be read; "+
				"check GitHub before trying again (until %s a retry returns this error): %w", k.number, tryAgainAt(now), err)
			s.full.merges.remember(k, writeMemo[mergeMemo]{err: err, at: now})
			s.unsure(ctx, k)
			return MergeResult{}, err
		}
		res := MergeResult{Merged: o.Merged || o.State == PullRequestMerged, SHA: o.SHA}
		if res.Merged {
			mergedAt := o.MergedAt
			if mergedAt.IsZero() {
				mergedAt = s.opts.Now()
			}
			// This month's merged count grows: the poll brings it, with the searches, which
			// trail the merge.
			s.statsDueNow("merged", "pr", k.String())
			// Before the branch is deleted, which may take long: the merge stands whatever
			// comes of that. Who asks for it meanwhile waits for the complete result.
			deleted := make(chan struct{})
			defer close(deleted)
			s.full.merges.remember(k, writeMemo[mergeMemo]{res: mergeMemo{pending: deleted}, at: s.opts.Now()})
			s.confirm(ctx, k, confirmed{
				own:   ownWrite{state: PullRequestMerged, mergedAt: mergedAt, updatedAt: o.UpdatedAt},
				lists: stateLists,
				detail: func(d *FullPullRequest) {
					d.ClosedAt = mergedAt
					d.MergeCommitSHA = cmp.Or(o.SHA, d.MergeCommitSHA)
					d.MergedBy = cmp.Or(o.MergedBy, d.MergedBy)
					d.AutoMerge, d.AutoMergeMethod = false, ""
					d.ViewerCanReopen = false
				},
			})
		} else {
			s.unsure(ctx, k)
		}
		res = s.finishMerge(ctx, k, &d, r, res)
		if p, ok := s.records.get(k); ok && res.Merged {
			// With the branch dealt with, so that a fetch finds it gone too.
			s.announceMerged(p, true)
		}
		s.log.Info("gh pull request merged", "pr", k.String(), "method", r.Method, "merged", res.Merged,
			"sha", res.SHA, "branch_deleted", res.BranchDeleted)
		return res, nil
	})
}

// mergeMemo is a merge's complete result, and whether it was asked to delete the branch.
type mergeMemo struct {
	res         MergeResult
	deleteAsked bool
	// pending is closed once the branch is dealt with and the complete result remembered; nil
	// in that one.
	pending <-chan struct{}
}

// recentMerge is the outcome of a merge of k within writeMemoTTL. One whose branch is still
// being deleted is waited for.
func (s *Store) recentMerge(ctx context.Context, k fullKey) (writeMemo[mergeMemo], bool, error) {
	m, ok := s.full.merges.recent(k, s.opts.Now())
	if !ok || m.res.pending == nil {
		return m, ok, nil
	}
	select {
	case <-m.res.pending:
	case <-ctx.Done():
		return writeMemo[mergeMemo]{}, false, ctx.Err()
	}
	m, ok = s.full.merges.recent(k, s.opts.Now())
	return m, ok, nil
}

// repeatMerge answers a merge within writeMemoTTL of the first: its outcome, plus that
// the branch stays when only the repeat asks to delete it. err ended the wait for it.
func repeatMerge(m writeMemo[mergeMemo], r MergeRequest, err error) (MergeResult, error) {
	if err != nil {
		return MergeResult{}, err
	}
	if m.err != nil {
		return MergeResult{}, m.err
	}
	res := m.res.res
	if r.DeleteBranch && !m.res.deleteAsked && res.Merged {
		res.Message += "; branch not deleted: the first merge did not ask"
	}
	return res, nil
}

// finishMerge runs on the worker: it deletes the head branch on GitHub when asked and
// allowed, once no open pull request is based on it any more (moveStacked), writes the message, and remembers the complete result for repeats.
func (s *Store) finishMerge(ctx context.Context, k fullKey, d *FullPullRequest, r MergeRequest, res MergeResult) MergeResult {
	pr := d.PullRequest
	if !res.Merged {
		res.Message = fmt.Sprintf("GitHub accepted the merge of #%d, but it is not merged yet", k.number)
	} else {
		res.Message = fmt.Sprintf("Merged #%d", k.number)
		if res.SHA != "" {
			res.Message += fmt.Sprintf(" (%s)", short(res.SHA))
		}
		remote := "origin/" + pr.HeadRef
		switch {
		case !r.DeleteBranch || pr.HeadRef == "":
		case pr.IsCrossRepository:
			// Not on origin: named as the fork has it.
			res.Message += fmt.Sprintf("; kept %s: it is in a fork", pr.HeadRef)
		case keepBranch(d) != "":
			res.Message += fmt.Sprintf("; kept %s: %s", remote, keepBranch(d))
		default:
			mctx, cancel := context.WithTimeout(ctx, branchDeleteTimeout)
			moved, _, err := s.moveStacked(mctx, k.slug, pr.HeadRef, pr.BaseRef)
			cancel()
			if len(moved) > 0 {
				res.Message += fmt.Sprintf("; moved %s to %s", Numbers(moved), pr.BaseRef)
			}
			if err == nil {
				dctx, cancel := context.WithTimeout(ctx, branchDeleteTimeout)
				err = s.deleteBranch(dctx, k, pr.HeadRef)
				cancel()
			}
			if err != nil {
				s.log.Warn("gh head branch delete failed", "pr", k.String(), "branch", pr.HeadRef, "err", err)
				res.Message += fmt.Sprintf("; kept %s: %v", remote, err)
			} else {
				res.BranchDeleted = true
				res.Message += fmt.Sprintf("; deleted %s", remote)
			}
		}
	}
	s.full.merges.remember(k, writeMemo[mergeMemo]{res: mergeMemo{res: res, deleteAsked: r.DeleteBranch}, at: s.opts.Now()})
	return res
}

// keepBranch says why a merge must not delete d's head branch even when asked (a
// fork's branch aside), or "". The default branch and the base branch are never
// deleted; an unknown default branch could be either.
func keepBranch(d *FullPullRequest) string {
	head := d.PullRequest.HeadRef
	switch {
	case d.DefaultBranch == "":
		return "the repository's default branch is unknown"
	case head == d.DefaultBranch:
		return "it is the repository's default branch"
	case head == d.PullRequest.BaseRef:
		return "it is the base branch"
	}
	return ""
}

// mergeWords are what a refusal of a merge or of auto-merge over a pull request that moved on
// says was not done, and what to look at it again before. The refusal says that it changed,
// not how to ask again, as the CLI, a page and a dialog that reads it again itself all show it.
type mergeWords struct{ notDone, do string }

var (
	mergeSaid     = mergeWords{"nothing was merged", "merge it"}
	autoMergeSaid = mergeWords{"auto-merge was not turned on", "turn it on"}
)

// mergeRefused maps GitHub's refusal of a merge or auto-merge mutation (w). Rate limits,
// permissions and a missing pull request keep their kinds; anything else (UNPROCESSABLE, or a
// part with no or an unknown type) is a failed precondition with GitHub's message, and a moved
// head or base says so.
func mergeRefused(k fullKey, pr *PullRequest, pe *PartialError, w mergeWords) error {
	err := writeRefused(pe) // pr_review.go
	if !errors.Is(err, ErrFailedPrecondition) {
		return err
	}
	switch branchMoved(pe) {
	case "head":
		return refuse.Changed("%w: pull request #%d has new commits on %s since it was shown, so %s; look at them before you %s",
			ErrFailedPrecondition, k.number, pr.HeadRef, w.notDone, w.do)
	case "base":
		return refuse.Changed("%w: pull request #%d: its base branch %s changed on GitHub just then, so %s; look at it again before you %s",
			ErrFailedPrecondition, k.number, pr.BaseRef, w.notDone, w.do)
	}
	return err
}

// headDiffers reports whether the client expects another head than d has.
func headDiffers(d *FullPullRequest, r MergeRequest) bool {
	return r.ExpectedHeadSHA != "" && !strings.EqualFold(d.PullRequest.HeadSHA, r.ExpectedHeadSHA)
}

// IsCommitSHA reports whether s is a full hex commit id (SHA-1 or SHA-256).
func IsCommitSHA(s string) bool {
	if len(s) != 40 && len(s) != 64 {
		return false
	}
	for _, c := range s {
		if !strings.ContainsRune("0123456789abcdefABCDEF", c) {
			return false
		}
	}
	return true
}

// short is a commit's first seven characters.
func short(sha string) string { return sha[:min(7, len(sha))] }

// keyLocks serializes work per pull request. The zero value is ready to use.
type keyLocks struct {
	mu sync.Mutex
	m  map[fullKey]chan struct{}
}

// lock waits until no one holds k (or ctx ends) and holds it until unlock.
func (l *keyLocks) lock(ctx context.Context, k fullKey) (unlock func(), err error) {
	for {
		l.mu.Lock()
		held, busy := l.m[k]
		if !busy {
			if l.m == nil {
				l.m = map[fullKey]chan struct{}{}
			}
			ch := make(chan struct{})
			l.m[k] = ch
			l.mu.Unlock()
			return func() {
				l.mu.Lock()
				delete(l.m, k)
				l.mu.Unlock()
				close(ch)
			}, nil
		}
		l.mu.Unlock()
		select {
		case <-held:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

// deleteBranch deletes a branch of k's repository through REST, on the worker. A branch
// GitHub already deleted (the repository deletes head branches on merge) counts as
// deleted.
func (s *Store) deleteBranch(ctx context.Context, k fullKey, branch string) error {
	rw, ok := s.opts.Runner.(RESTWriter)
	if !ok {
		return errors.New("the runner cannot send REST writes")
	}
	owner, name := splitSlug(k.slug)
	segs := strings.Split(branch, "/")
	for i, seg := range segs {
		segs[i] = url.PathEscape(seg)
	}
	path := fmt.Sprintf(restGitRef, owner, name, strings.Join(segs, "/"))
	_, err := s.restWrite(ctx, rw, http.MethodDelete, path, nil)
	if errors.Is(err, ErrFailedPrecondition) && strings.Contains(strings.ToLower(err.Error()), "reference does not exist") {
		return nil
	}
	return err
}

// mergeMethodName is a method as GitHub's merge button names it.
func mergeMethodName(m MergeMethod) string {
	switch m {
	case MergeSquash:
		return "squash"
	case MergeRebase:
		return "rebase"
	}
	return "a merge commit"
}

// branchMoved says which branch GitHub reports moved when it refused a merge: "head"
// ("Head branch was modified. Review and try the merge again."), "base" ("Base branch
// was modified."), or "".
func branchMoved(pe *PartialError) string {
	for _, e := range pe.Errors {
		m := strings.ToLower(e.Message)
		switch {
		case strings.Contains(m, "head branch was modified") || strings.Contains(m, "expected head"):
			return "head"
		case strings.Contains(m, "base branch was modified"):
			return "base"
		}
	}
	return ""
}
