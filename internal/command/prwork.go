package command

import (
	"cmp"
	"slices"
	"strings"
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Where a task about a pull request goes: the rule that pr.task follows without --thread, and
// that pr.get's work says for whoever asks, so that the window, a page, a plugin's view and an
// agent all get the same answer. Only the user's own threads that link the pull request are
// candidates: the sidebar's, and Ember's.
//
// A task that pushes (checks, changes, conversations, conflicts, behind) goes to the thread
// that asks when it is one of them, archived or not: the user looks at it, so the work belongs
// there. Otherwise it starts a new thread. The others that link the pull request, archived
// ones left out, are the other places it can go, the most recently active first.
//
// A review goes to a review thread: one whose link pr.task review made, not archived. One that
// was handed this head is opened, and nothing is sent. Otherwise the one handed a review most
// recently gets a review of what changed since. Without one a review starts a new thread: it is
// a thread of its own unless the user picks another, so the thread that asks is not chosen.
//
// The thread whose agent asks is no candidate at all. An agent that could do the work itself
// asks in order to hand it over, so its own thread never gets it back.

// PRWorkThread is a thread that links the pull request, as the rule reads it.
type PRWorkThread struct {
	ID       string
	Archived bool
	// Activity is its last activity, else its creation; zero when neither is known.
	Activity time.Time
	// User: one of the user's own threads, in the sidebar (no owner, not a resident, no
	// creator that still exists) or Ember's.
	User bool
	// Review: its link has the review role (pr.task review made it). ReviewHead is the head
	// it was handed, "" when not known, and ReviewedAt when.
	Review     bool
	ReviewHead string
	ReviewedAt time.Time
}

// PRWorkInput is what the rule decides from.
type PRWorkInput struct {
	// Head is the pull request's head commit, "" when not known: a review thread then counts
	// as one of this head, since nothing says that it changed.
	Head string
	// Asker is the thread that asks: the one the window shows, or the thread of a page or of a
	// plugin's view. "" for none.
	Asker string
	// Self is the thread whose agent asks, "" for none: it is no candidate at all.
	Self string
	// Threads are the threads that link the pull request (others are ignored).
	Threads []PRWorkThread
	// Clones is the repository that a new thread clones first: no project is a clone of it. ""
	// when one is.
	Clones string
}

// PRWorkTarget is a place a task can go: a thread, or a new one (Thread "").
type PRWorkTarget struct {
	Thread string
	// Asker: it is the thread that asks.
	Asker bool
	// Opens: a review of this head is there already, so the thread is opened and nothing is sent.
	Opens bool
}

// PRWorkRoute is where a task goes, and the other places it can go.
type PRWorkRoute struct {
	// Goes is where it goes when nobody picks: one of Targets.
	Goes PRWorkTarget
	// Targets are every place it can go, in the order of the window's menu.
	Targets []PRWorkTarget
}

// PRWorkReviewed is the review thread that a review is about: the one of this head, else the
// one handed a review most recently.
type PRWorkReviewed struct {
	Thread string
	// Head is the head it was handed, "" when not known.
	Head string
	// Current: it was handed this head (or the head is not known).
	Current bool
}

// PRWork is where the tasks about a pull request go, for one caller.
type PRWork struct {
	// Fix is for a task that pushes; Review for a review.
	Fix, Review PRWorkRoute
	// Reviewed is nil when no thread reviews the pull request.
	Reviewed *PRWorkReviewed
	// Clones is PRWorkInput.Clones.
	Clones string
}

// Route is the route for a pr.task kind: Review for a review, Fix for the others.
func (w PRWork) Route(review bool) PRWorkRoute {
	if review {
		return w.Review
	}
	return w.Fix
}

// RoutePRWork is the rule (see the top of the file).
func RoutePRWork(in PRWorkInput) PRWork {
	fresh := PRWorkTarget{}
	var mine []PRWorkThread
	for _, t := range in.Threads {
		if t.User && t.ID != "" && t.ID != in.Self {
			mine = append(mine, t)
		}
	}
	byActivity := func(a, b PRWorkThread) int {
		return cmp.Or(b.Activity.Compare(a.Activity), strings.Compare(a.ID, b.ID))
	}
	slices.SortStableFunc(mine, byActivity)
	target := func(t PRWorkThread) PRWorkTarget { return PRWorkTarget{Thread: t.ID, Asker: t.ID == in.Asker} }

	var fix PRWorkRoute
	var others []PRWorkTarget
	for _, t := range mine {
		switch {
		case t.ID == in.Asker && in.Asker != "":
			fix.Goes = target(t)
		case !t.Archived:
			others = append(others, target(t))
		}
	}
	if fix.Goes.Thread != "" {
		fix.Targets = append([]PRWorkTarget{fix.Goes}, others...)
	} else {
		fix.Targets = others
	}
	fix.Targets = append(fix.Targets, fresh)

	out := PRWork{Fix: fix, Clones: in.Clones}
	var reviews, linking []PRWorkThread
	for _, t := range mine {
		if t.Archived {
			continue
		}
		linking = append(linking, t)
		if t.Review {
			reviews = append(reviews, t)
		}
	}
	slices.SortStableFunc(reviews, func(a, b PRWorkThread) int { return cmp.Or(b.ReviewedAt.Compare(a.ReviewedAt), byActivity(a, b)) })
	var onHead *PRWorkThread
	for i, t := range reviews {
		if in.Head == "" || sameSHA(t.ReviewHead, in.Head) {
			onHead = &reviews[i]
			break
		}
	}
	switch {
	case onHead != nil:
		open := target(*onHead)
		open.Opens = true
		out.Review = PRWorkRoute{Goes: open, Targets: []PRWorkTarget{open, fresh}}
		out.Reviewed = &PRWorkReviewed{Thread: onHead.ID, Head: onHead.ReviewHead, Current: true}
	case len(reviews) > 0:
		var targets []PRWorkTarget
		for _, t := range reviews {
			targets = append(targets, target(t))
		}
		out.Review = PRWorkRoute{Goes: targets[0], Targets: append(targets, fresh)}
		out.Reviewed = &PRWorkReviewed{Thread: reviews[0].ID, Head: reviews[0].ReviewHead}
	default:
		targets := []PRWorkTarget{fresh}
		for _, t := range linking {
			targets = append(targets, target(t))
		}
		out.Review = PRWorkRoute{Goes: fresh, Targets: targets}
	}
	return out
}

// sameSHA: a and b are the same commit, both known, case aside.
func sameSHA(a, b string) bool {
	return a != "" && b != "" && strings.EqualFold(a, b)
}

// PRWorkThreads are the threads among threads that link the pull request (number, under any of
// slugs), as the rule reads them. exists says whether a thread is there at all, archived ones
// included: a thread whose creator still exists is its creator's, not the user's.
func PRWorkThreads(threads []*v1.Thread, exists func(id string) bool, slugs []string, n int) []PRWorkThread {
	var out []PRWorkThread
	for _, t := range threads {
		link, ok := prWorkLink(t, slugs, n)
		if !ok {
			continue
		}
		w := PRWorkThread{
			ID:       t.GetId(),
			Archived: t.GetArchivedAt() != nil,
			Activity: protoTime(cmp.Or(t.GetLastActivityAt(), t.GetCreatedAt())),
			User:     userThread(t, exists),
		}
		if link.GetRole() == v1.LinkedPullRequestRole_LINKED_PULL_REQUEST_ROLE_REVIEW {
			w.Review, w.ReviewHead, w.ReviewedAt = true, strings.TrimSpace(link.GetReviewHeadSha()), protoTime(link.GetReviewedAt())
		}
		out = append(out, w)
	}
	return out
}

// prWorkLink is t's link to the pull request, a review one first and of them the one handed
// most recently (a thread with links under an old and a new name of the repository).
func prWorkLink(t *v1.Thread, slugs []string, n int) (*v1.LinkedPullRequest, bool) {
	var found *v1.LinkedPullRequest
	for _, l := range t.GetLinkedPullRequests() {
		if int(l.GetNumber()) != n || !slugIn(l.GetSlug(), slugs) {
			continue
		}
		review := l.GetRole() == v1.LinkedPullRequestRole_LINKED_PULL_REQUEST_ROLE_REVIEW
		switch {
		case found == nil:
			found = l
		case review && found.GetRole() != v1.LinkedPullRequestRole_LINKED_PULL_REQUEST_ROLE_REVIEW:
			found = l
		case review && protoTime(l.GetReviewedAt()).After(protoTime(found.GetReviewedAt())):
			found = l
		}
	}
	return found, found != nil
}

// userThread: t is one of the user's own threads, Ember's or one that the sidebar lists (no
// owner, not a resident, and no creator that still exists).
func userThread(t *v1.Thread, exists func(id string) bool) bool {
	if t.GetKind() == v1.ThreadKind_THREAD_KIND_RESIDENT {
		return t.GetResidentName() == EmberResident
	}
	return t.GetOwner() == "" && (t.GetCreatedBy() == "" || !exists(t.GetCreatedBy()))
}

// EmberResident is the name of Ember's resident thread (internal/store/ember.Name).
const EmberResident = "ember"

// protoTime is ts as a time, the zero time for none.
func protoTime(ts *timestamppb.Timestamp) time.Time {
	if ts == nil {
		return time.Time{}
	}
	return ts.AsTime()
}

// PRWorkClones is the repository that a new thread for the pull request clones first: canon,
// GitHub's name for it (else slug), when no project is a clone of slug or canon. "" when one is.
func PRWorkClones(projects []*v1.Project, slug, canon string) string {
	if len(clonesOf(projects, slug)) > 0 || canon != "" && len(clonesOf(projects, canon)) > 0 {
		return ""
	}
	return cmp.Or(canon, slug)
}

// PRWorkPublic is w as pr.get gives it (pageapi.Work).
func PRWorkPublic(w PRWork) pageapi.Work {
	place := func(t PRWorkTarget) pageapi.WorkPlace {
		return pageapi.WorkPlace{ThreadID: t.Thread, Asks: t.Asker, Opens: t.Opens}
	}
	route := func(r PRWorkRoute) pageapi.WorkRoute {
		out := pageapi.WorkRoute{Goes: place(r.Goes), Places: make([]pageapi.WorkPlace, 0, len(r.Targets))}
		for _, t := range r.Targets {
			out.Places = append(out.Places, place(t))
		}
		return out
	}
	out := pageapi.Work{Fix: route(w.Fix), Review: route(w.Review), Clones: w.Clones}
	if r := w.Reviewed; r != nil {
		out.Reviewed = &pageapi.WorkReviewed{ThreadID: r.Thread, Head: r.Head, Current: r.Current}
	}
	return out
}
