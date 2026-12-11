package daemon

import (
	"cmp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// The review cards and review threads (docs/notes/notifications-github.md): a thread
// pr.task review-request handed a pull request (its link's Role is review) is the pull
// request's review thread. "Review requested" and "Review again" follow it:
//
//   - no review thread: Open PR and Review in new thread (pr.task review-request
//     --no-clone, focused: a worktree on the head branch and the review link);
//   - a review thread that has not taken the push: the card names it, Open PR and
//     Re-review in same thread (pr.task review-request --thread <id>, no focus);
//   - a review thread took the push (its recorded head is the head now): no card, and an
//     active one is withdrawn, except "Review again" for a dismissed review, which names
//     the thread with Open PR only.

// ghReviewThread is a thread's review link to a pull request.
type ghReviewThread struct {
	ID string
	// HeadSHA is the head the thread was handed (or took with a head_pushed wake); "" when
	// not known.
	HeadSHA string
	At      time.Time
}

// reviewThreads lists, per pull request, the threads that are not archived (snoozed ones
// count) with a review link to it, the latest hand-off first (then the id).
func reviewThreads(s *thread.Snapshot) map[ghPR][]ghReviewThread {
	out := map[ghPR][]ghReviewThread{}
	if s == nil {
		return out
	}
	for _, th := range s.Threads {
		if !th.ArchivedAt.IsZero() {
			continue
		}
		for _, l := range th.LinkedPullRequests {
			if l.Role != thread.LinkReview {
				continue
			}
			k := ghPR{strings.ToLower(l.Slug), l.Number}
			out[k] = append(out[k], ghReviewThread{ID: th.ID, HeadSHA: l.ReviewHeadSHA, At: l.ReviewedAt})
		}
	}
	for _, list := range out {
		slices.SortFunc(list, func(a, b ghReviewThread) int { return cmp.Or(b.At.Compare(a.At), strings.Compare(a.ID, b.ID)) })
	}
	return out
}

// ghReviewState is where a pull request's review threads stand against its head now.
type ghReviewState struct {
	// Latest is the review thread with the latest hand-off; "" for none.
	Latest string
	// TookBy is the latest review thread whose recorded head is the head now; "" when
	// none took the push (or the head is not known).
	TookBy string
}

func reviewStateOf(p gh.PullRequest, in ghNotifyInput) ghReviewState {
	list := in.Reviews[ghPROf(p)]
	var st ghReviewState
	if len(list) > 0 {
		st.Latest = list[0].ID
	}
	head := strings.TrimSpace(p.HeadSHA)
	for _, r := range list {
		if head != "" && r.HeadSHA != "" && strings.EqualFold(strings.TrimSpace(r.HeadSHA), head) {
			st.TookBy = r.ID
			break
		}
	}
	return st
}

const (
	labelReviewNew  = "Review in new thread"
	labelReviewSame = "Re-review in same thread"
)

// taskVerb is the pull request page's task command, which the review buttons run.
const taskVerb = "pr.task"

func reviewTaskAction(label string, p gh.PullRequest, args map[string]string) notification.ActionSpec {
	a := map[string]string{"repo-slug": ghRepoName(p), "number": strconv.Itoa(p.Number), "kind": "review-request"}
	for k, v := range args {
		a[k] = v
	}
	return notification.ActionSpec{Action: notification.Action{Label: label, Kind: notification.KindCommand, Command: taskVerb, Args: a},
		Resolves: noResolve}
}

// reviewActions are a review card's buttons and the thread it names, given st (the push
// is not taken, or the card is the dismissed exception: onlyOpen).
func reviewActions(p gh.PullRequest, st ghReviewState, onlyOpen bool) (string, []notification.ActionSpec) {
	switch {
	case onlyOpen:
		return st.TookBy, []notification.ActionSpec{openAction(p)}
	case st.Latest != "":
		return st.Latest, []notification.ActionSpec{openAction(p), reviewTaskAction(labelReviewSame, p, map[string]string{"thread": st.Latest})}
	}
	// --no-clone: from the bell a repository no project is a clone of gets a thread with
	// no project, not a clone (the pull request page's button clones).
	return "", []notification.ActionSpec{openAction(p), reviewTaskAction(labelReviewNew, p, map[string]string{"no-clone": "true"})}
}

// reviewTaken reports whether pr's review cards are known to be gone because a review
// thread took its head (TookBy): the PR as the requested or reviewed list has it.
func (x ghIndex) reviewTaken(pr ghPR, in ghNotifyInput) bool {
	p, ok := x.requested[pr]
	if !ok {
		p, ok = x.reviewed[pr]
	}
	return ok && reviewStateOf(p, in).TookBy != ""
}
