package command

import (
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

var workEpoch = time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)

// workAt is a time n minutes after workEpoch.
func workAt(n int) time.Time { return workEpoch.Add(time.Duration(n) * time.Minute) }

func linking(id string, activity int, edits ...func(*PRWorkThread)) PRWorkThread {
	t := PRWorkThread{ID: id, User: true}
	if activity > 0 {
		t.Activity = workAt(activity)
	}
	for _, e := range edits {
		e(&t)
	}
	return t
}

var (
	archivedThread = func(t *PRWorkThread) { t.Archived = true }
	notUser        = func(t *PRWorkThread) { t.User = false }
)

func reviewed(head string, at int) func(*PRWorkThread) {
	return func(t *PRWorkThread) { t.Review, t.ReviewHead, t.ReviewedAt = true, head, workAt(at) }
}

// workRoute is a route as strings: where it goes, then the menu in order, each "new", "asker:id",
// "open:id" or "id".
func workRoute(r PRWorkRoute) []string {
	s := func(t PRWorkTarget) string {
		switch {
		case t.Thread == "":
			return "new"
		case t.Opens:
			return "open:" + t.Thread
		case t.Asker:
			return "asker:" + t.Thread
		}
		return t.Thread
	}
	out := []string{s(r.Goes), "|"}
	for _, t := range r.Targets {
		out = append(out, s(t))
	}
	return out
}

func TestRoutePRWorkFix(t *testing.T) {
	for _, tc := range []struct {
		name        string
		asker, self string
		threads     []PRWorkThread
		want        string
	}{
		{name: "the thread that asks links it: it goes there, then the others, then a new thread",
			asker: "a", threads: []PRWorkThread{linking("a", 0), linking("b", 5)}, want: "asker:a | asker:a b new"},
		{name: "the thread that asks does not link it: a new thread, listed last",
			asker: "a", threads: []PRWorkThread{linking("b", 0)}, want: "new | b new"},
		{name: "nobody's thread asks: the linking threads, then a new thread",
			threads: []PRWorkThread{linking("b", 0)}, want: "new | b new"},
		{name: "archived threads are left out of the others",
			threads: []PRWorkThread{linking("b", 0, archivedThread), linking("c", 0)}, want: "new | c new"},
		{name: "an archived thread that asks and links it still gets it",
			asker: "a", threads: []PRWorkThread{linking("a", 0, archivedThread)}, want: "asker:a | asker:a new"},
		{name: "others: the most recently active first, no cap",
			threads: []PRWorkThread{linking("b", 10), linking("c", 40), linking("d", 30), linking("e", 20), linking("f", 1)},
			want:    "new | c d e b f new"},
		{name: "the same activity: by id",
			threads: []PRWorkThread{linking("c", 0), linking("b", 0)}, want: "new | b c new"},
		{name: "a child thread whose creator exists is never a target, however recent",
			threads: []PRWorkThread{linking("child", 99, notUser), linking("parent", 1)}, want: "new | parent new"},
		{name: "a child thread that asks (opened from its creator) does not get it",
			asker: "child", threads: []PRWorkThread{linking("child", 0, notUser), linking("parent", 0)}, want: "new | parent new"},
		{name: "Ember's thread links it: among the others by activity",
			asker: "a", threads: []PRWorkThread{linking("a", 0), linking("ember", 99), linking("b", 5)}, want: "asker:a | asker:a ember b new"},
		{name: "an agent's own thread is no candidate: it hands the work over",
			self: "a", threads: []PRWorkThread{linking("a", 99), linking("b", 5)}, want: "new | b new"},
		{name: "an agent that names its own thread as the one that asks still does not get it back",
			asker: "a", self: "a", threads: []PRWorkThread{linking("a", 0)}, want: "new | new"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := RoutePRWork(PRWorkInput{Asker: tc.asker, Self: tc.self, Threads: tc.threads, Head: strings.Repeat("a", 40)})
			if want, got := strings.Fields(tc.want), workRoute(got.Fix); !slices.Equal(want, got) {
				t.Errorf("fix = %v, want %v", got, want)
			}
		})
	}
}

func TestRoutePRWorkReview(t *testing.T) {
	head, old := strings.Repeat("a", 40), strings.Repeat("c", 40)
	for _, tc := range []struct {
		name     string
		head     string
		asker    string
		self     string
		threads  []PRWorkThread
		want     string
		reviewed *PRWorkReviewed
	}{
		{name: "no review thread: a new thread, first, then the linking threads by activity",
			threads: []PRWorkThread{linking("b", 5), linking("c", 9)}, want: "new | new c b"},
		{name: "no review thread, and the thread that asks links it: still a new thread, a review is a thread of its own",
			asker: "b", threads: []PRWorkThread{linking("b", 5)}, want: "new | new asker:b"},
		{name: "archived linking threads and child threads are left out",
			threads: []PRWorkThread{linking("b", 0, archivedThread), linking("child", 99, notUser), linking("c", 0)}, want: "new | new c"},
		{name: "an archived review thread is no review thread",
			threads: []PRWorkThread{linking("r", 0, archivedThread, reviewed(old, 50)), linking("c", 0)}, want: "new | new c"},
		{name: "a child's review link does not count",
			threads: []PRWorkThread{linking("child", 0, notUser, reviewed(head, 50))}, want: "new | new"},
		{name: "a review of another head: a review of what changed there, then a new thread",
			threads: []PRWorkThread{linking("r", 0, reviewed(old, 50)), linking("plain", 99)}, want: "r | r new",
			reviewed: &PRWorkReviewed{Thread: "r", Head: old}},
		{name: "several reviews: the most recently handed first, not the most recently active; plain links left out",
			threads: []PRWorkThread{linking("r1", 99, reviewed(old, 10)), linking("r2", 0, reviewed(old, 30)), linking("r3", 0, reviewed("", 20)), linking("plain", 100)},
			want:    "r2 | r2 r3 r1 new", reviewed: &PRWorkReviewed{Thread: "r2", Head: old}},
		{name: "the head it was handed is not known: changed",
			threads: []PRWorkThread{linking("r", 0, reviewed("", 50))}, want: "r | r new", reviewed: &PRWorkReviewed{Thread: "r"}},
		{name: "a review of this head, case aside: it opens, and nothing is sent; then a new thread",
			threads: []PRWorkThread{linking("r", 0, reviewed(strings.ToUpper(head), 50)), linking("plain", 0)}, want: "open:r | open:r new",
			reviewed: &PRWorkReviewed{Thread: "r", Head: strings.ToUpper(head), Current: true}},
		{name: "an older review of this head beats a newer one of another",
			threads: []PRWorkThread{linking("old", 0, reviewed(head, 10)), linking("new", 0, reviewed(old, 30))}, want: "open:old | open:old new",
			reviewed: &PRWorkReviewed{Thread: "old", Head: head, Current: true}},
		{name: "the pull request's head is not known: nothing says it changed",
			head: "-", threads: []PRWorkThread{linking("r1", 0, reviewed(old, 10)), linking("r2", 0, reviewed(old, 30))}, want: "open:r2 | open:r2 new",
			reviewed: &PRWorkReviewed{Thread: "r2", Head: old, Current: true}},
		{name: "an agent in the review thread of this head does not get it back: another review thread does",
			self: "r1", threads: []PRWorkThread{linking("r1", 0, reviewed(head, 30)), linking("r2", 0, reviewed(old, 10))}, want: "r2 | r2 new",
			reviewed: &PRWorkReviewed{Thread: "r2", Head: old}},
		{name: "an agent in the only review thread: a new thread",
			self: "r", threads: []PRWorkThread{linking("r", 0, reviewed(head, 30))}, want: "new | new"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := head
			if tc.head == "-" {
				h = ""
			}
			got := RoutePRWork(PRWorkInput{Head: h, Asker: tc.asker, Self: tc.self, Threads: tc.threads})
			if want, route := strings.Fields(tc.want), workRoute(got.Review); !slices.Equal(want, route) {
				t.Errorf("review = %v, want %v", route, want)
			}
			if !reflect.DeepEqual(tc.reviewed, got.Reviewed) {
				t.Errorf("reviewed = %+v, want %+v", got.Reviewed, tc.reviewed)
			}
		})
	}
}

func TestRoutePRWorkClones(t *testing.T) {
	got := RoutePRWork(PRWorkInput{Clones: "o/r"})
	if got.Clones != "o/r" || got.Fix.Goes.Thread != "" || got.Review.Goes.Thread != "" {
		t.Errorf("got %+v, want new threads that clone o/r first", got)
	}
}

func TestPRWorkThreads(t *testing.T) {
	ts := func(n int) *timestamppb.Timestamp { return timestamppb.New(workAt(n)) }
	link := func(slug string, n int32) *v1.LinkedPullRequest { return &v1.LinkedPullRequest{Slug: slug, Number: n} }
	review := func(slug string, head string, at int) *v1.LinkedPullRequest {
		return &v1.LinkedPullRequest{Slug: slug, Number: 7, Role: v1.LinkedPullRequestRole_LINKED_PULL_REQUEST_ROLE_REVIEW, ReviewHeadSha: head, ReviewedAt: ts(at)}
	}
	threads := []*v1.Thread{
		{Id: "plain", LastActivityAt: ts(5), CreatedAt: ts(1), LinkedPullRequests: []*v1.LinkedPullRequest{link("o/r", 7)}},
		{Id: "created", CreatedAt: ts(2), LinkedPullRequests: []*v1.LinkedPullRequest{link("O/R", 7)}},
		{Id: "renamed", LinkedPullRequests: []*v1.LinkedPullRequest{link("o/old-name", 7)}},
		{Id: "elsewhere", LinkedPullRequests: []*v1.LinkedPullRequest{link("o/r", 8), link("x/y", 7)}},
		{Id: "child", CreatedBy: "plain", LinkedPullRequests: []*v1.LinkedPullRequest{link("o/r", 7)}},
		{Id: "orphan", CreatedBy: "removed", LinkedPullRequests: []*v1.LinkedPullRequest{link("o/r", 7)}},
		{Id: "plugin", Owner: "plugin:hello", LinkedPullRequests: []*v1.LinkedPullRequest{link("o/r", 7)}},
		{Id: "ember", Kind: v1.ThreadKind_THREAD_KIND_RESIDENT, ResidentName: EmberResident, LinkedPullRequests: []*v1.LinkedPullRequest{link("o/r", 7)}},
		{Id: "resident", Kind: v1.ThreadKind_THREAD_KIND_RESIDENT, ResidentName: "other", LinkedPullRequests: []*v1.LinkedPullRequest{link("o/r", 7)}},
		{Id: "gone", ArchivedAt: ts(9), LinkedPullRequests: []*v1.LinkedPullRequest{link("o/r", 7)}},
		{Id: "reviews", LinkedPullRequests: []*v1.LinkedPullRequest{link("o/r", 7), review("o/old-name", "aaa", 3), review("o/r", "bbb", 4)}},
	}
	exists := func(id string) bool {
		for _, t := range threads {
			if t.GetId() == id {
				return true
			}
		}
		return false
	}
	got := PRWorkThreads(threads, exists, []string{"o/r", "o/old-name"}, 7)
	want := []PRWorkThread{
		{ID: "plain", User: true, Activity: workAt(5)},
		{ID: "created", User: true, Activity: workAt(2)},
		{ID: "renamed", User: true},
		{ID: "child"},
		{ID: "orphan", User: true},
		{ID: "plugin"},
		{ID: "ember", User: true},
		{ID: "resident"},
		{ID: "gone", User: true, Archived: true},
		{ID: "reviews", User: true, Review: true, ReviewHead: "bbb", ReviewedAt: workAt(4)},
	}
	if !reflect.DeepEqual(want, got) {
		t.Errorf("PRWorkThreads =\n%+v\nwant\n%+v", got, want)
	}
}
