package gh

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/slowread"
)

// However the store learns something new of a pull request, all that shows it is told in one
// change, so that a page with several of them never shows the old one beside the new one.
func TestARecordChangesInOneChange(t *testing.T) {
	ctx := context.Background()
	retitle := func(w *writeWorld, title string) {
		w.g.edit("PR_1", func(p *PullRequest) { p.Title, p.UpdatedAt = title, p.UpdatedAt.Add(time.Minute) })
	}
	for name, do := range map[string]func(*testing.T, *writeWorld) error{
		"a poll": func(t *testing.T, w *writeWorld) error {
			retitle(w, "polled")
			w.poll(t)
			return nil
		},
		"a read of the detail": func(_ *testing.T, w *writeWorld) error {
			retitle(w, "read")
			_, err := w.s.FullPullRequest(ctx, "o/r", 1, true)
			return err
		},
		"a write": func(_ *testing.T, w *writeWorld) error {
			_, err := w.s.SetPullRequestDraft(ctx, "o/r", 1, true)
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWriteWorld(t)
			head := w.g.prs["PR_1"].HeadRef
			w.g.setBranch("o/r", head, "PR_1")
			for what, read := range map[string]func() error{
				"its branch": func() error { _, err := w.s.BranchPullRequests(ctx, "o/r", head); return err },
				"its detail": func() error { _, err := w.s.FullPullRequest(ctx, "o/r", 1, false); return err },
				"its record": func() error { _, err := w.s.PullRequestSummary(ctx, "o/r", 1); return err },
			} {
				if err := read(); err != nil {
					t.Fatal(what, err)
				}
			}
			w.poll(t)

			q := bus.NewQueue(w.b, 0, func() {})
			defer q.Close()
			for _, of := range []reflect.Type{reflect.TypeFor[PullRequestUpdated](), reflect.TypeFor[PullRequestDetailUpdated](),
				reflect.TypeFor[DashboardUpdated](), reflect.TypeFor[BranchPullRequestsUpdated]()} {
				q.Listen(of)
			}
			if err := do(t, w); err != nil {
				t.Fatal(err)
			}
			// One more poll finds nothing that was held back.
			w.poll(t)
			told := 0
			for _, c := range q.Take() {
				var of []string
				for _, e := range c.Events {
					switch e := e.Value.(type) {
					case PullRequestUpdated:
						if e.Number == 1 {
							of = append(of, "record")
						}
					case PullRequestDetailUpdated:
						if e.Number == 1 && !e.Unchanged {
							of = append(of, "detail")
						}
					case DashboardUpdated:
						of = append(of, "dashboard")
					case BranchPullRequestsUpdated:
						if e.HeadRef == head {
							of = append(of, "branch")
						}
					}
				}
				slices.Sort(of)
				if !slices.Contains(of, "record") {
					continue
				}
				told++
				if got := fmt.Sprint(slices.Compact(of)); got != "[branch dashboard detail record]" {
					t.Errorf("change %d of the record is one of %s", told, got)
				}
			}
			if told == 0 {
				t.Error("nobody was told")
			}
		})
	}
}

// A poll that needs several requests for what moved tells of the answer to one before it sends
// the next. Reads have the new state from the answer on, and a request may take seconds.
func TestNoRequestBetweenAStateAndItsEvent(t *testing.T) {
	ctx := context.Background()
	g := newFakeGitHub()
	t0 := time.Date(2026, 10, 8, 12, 0, 0, 0, time.UTC)
	g.setRepo("o/r", &fakeRepo{branch: "main", sha: "m1"})
	for n := 1; n <= 3; n++ {
		g.addPR(fakePR(fmt.Sprintf("PR_%d", n), "o/r", n, t0), sectionAuthored)
	}
	f, b := (&fakeRunner{}).serve(g), bus.New()
	opts := testOptions(openTestDB(t), f, b)
	opts.DetailBatch = 1
	s := startStore(t, opts)
	if err := s.Track("o/r"); err != nil {
		t.Fatal(err)
	}
	firstPollDone(t, s)

	title := func(n int) string {
		p, err := s.PullRequestSummary(ctx, "o/r", n)
		if err != nil {
			t.Error(err)
		}
		return p.Title
	}
	told := map[int]string{}
	for n := 1; n <= 3; n++ {
		told[n] = title(n)
		g.edit(fmt.Sprintf("PR_%d", n), func(p *PullRequest) { p.Title, p.UpdatedAt = "new", p.UpdatedAt.Add(time.Minute) })
	}
	q := bus.NewQueue(b, 0, func() {})
	defer q.Close()
	q.Listen(reflect.TypeFor[PullRequestUpdated]())
	requests := 0
	f.setDoc(func(op, doc string, vars map[string]any) (json.RawMessage, error) {
		if op == "PullRequestDetails" {
			requests++
			for _, c := range q.Take() {
				for _, e := range c.Events {
					n := e.Value.(PullRequestUpdated).Number
					told[n] = title(n)
				}
			}
			for n, was := range told {
				if now := title(n); now != was {
					t.Errorf("request %d goes out while #%d reads %q and nobody was told", requests, n, now)
				}
			}
		}
		return g.respond(op, doc, vars)
	})
	pollOnce(t, s, f)
	if requests != 3 {
		t.Errorf("%d requests for three pull requests", requests)
	}
	for n := range told {
		if got := title(n); got != "new" {
			t.Errorf("#%d reads %q after the poll", n, got)
		}
	}
}

// A read that has to ask GitHub says so, and one that has an answer does not.
func TestReadsSayThatTheyWaitForGitHub(t *testing.T) {
	w := newWriteWorld(t)
	waits := func(read func(ctx context.Context) error) bool {
		t.Helper()
		said := false
		if err := read(slowread.Tell(context.Background(), func() { said = true })); err != nil {
			t.Fatal(err)
		}
		return said
	}
	detail := func(ctx context.Context) error { _, err := w.s.FullPullRequest(ctx, "o/r", 4, false); return err }
	if !waits(detail) {
		t.Error("the first read of a detail did not say that it waits")
	}
	if waits(detail) {
		t.Error("a detail that is there waits")
	}
}
