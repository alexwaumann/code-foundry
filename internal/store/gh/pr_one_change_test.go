package gh

import (
	"context"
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
