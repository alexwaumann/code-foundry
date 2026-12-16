package plugin

import (
	"context"
	"log/slog"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// details answers each read of pr.detail, in the order they start, with the title that it is
// given, "" for a failure.
type details struct{ reads chan chan string }

func (details) Normalize(*pageapi.PullRequestTarget) error { return nil }
func (d details) Read(ctx context.Context, _ pageapi.PullRequestTarget) (pageapi.GetPullRequestDetailResponse, error) {
	answer := make(chan string)
	d.reads <- answer
	select {
	case title := <-answer:
		if title == "" {
			return pageapi.GetPullRequestDetailResponse{}, pageapi.Errorf(pageapi.Unavailable, "offline")
		}
		return titled(title), nil
	case <-ctx.Done():
		return pageapi.GetPullRequestDetailResponse{}, ctx.Err()
	}
}
func (details) Changes(pageapi.PullRequestTarget) []Change { return nil }

func titled(title string) pageapi.GetPullRequestDetailResponse {
	const open, clean = "MERGEABLE_MERGEABLE", "MERGE_STATE_STATUS_CLEAN"
	return pageapi.GetPullRequestDetailResponse{Detail: &pageapi.PullRequestDetail{
		Summary: pageapi.PullRequest{Title: title, ReviewDecision: "REVIEW_DECISION_APPROVED", State: "PULL_REQUEST_STATE_OPEN", Mergeable: open, MergeStateStatus: clean},
		Commit:  pageapi.PullRequestAtCommit{Mergeable: open, MergeStateStatus: clean}, AutoMergeMethod: "PULL_REQUEST_MERGE_METHOD_UNSPECIFIED",
	}}
}

// refreshTest has a page that watches org/repo#12. read is the read that started next, to give
// its answer to. refresh is the end of a manual refresh, and what it returns is closed once the
// refresh is done. page checks what the page got last, "" for nothing.
func refreshTest(t *testing.T, f func(read func() chan<- string, refresh func() <-chan struct{}, page func(title string))) {
	synctest.Test(t, func(t *testing.T) {
		d := details{reads: make(chan chan string, 10)}
		m := &Manager{log: slog.Default(), providers: map[string]Provider{"pr.detail": Watched(pageapi.PRDetail, d)}}
		args := map[string]string{"repo-slug": "org/repo", "number": "12"}
		if m.refreshing("pr.merge", args) != nil {
			t.Fatal("a merge is taken for a refresh")
		}
		m.refreshing("pr.refresh", args)(t.Context()) // nobody watches: it reads nothing
		r, err := m.open(m.providers["pr.detail"], pageCall{args: `{"repo":"org/repo","number":12}`})
		if err != nil {
			t.Fatal(err)
		}
		ch, err := m.resources.watch(t.Context(), r, resourceOwner{})
		if err != nil {
			t.Fatal(err)
		}
		read := func() chan<- string { return <-d.reads }
		f(read, func() <-chan struct{} {
			done := make(chan struct{})
			go func() { defer close(done); m.refreshing("pr.refresh", args)(t.Context()) }()
			return done
		}, func(title string) {
			t.Helper()
			synctest.Wait()
			want := ""
			if title != "" {
				raw, err := EncodeResult(titled(title), "pr.detail")
				if err != nil {
					t.Fatal(err)
				}
				want = string(raw)
			}
			var got ResourceSnapshot
			select {
			case got = <-ch:
			default:
			}
			if got.Err != nil || string(got.Data) != want {
				t.Fatalf("the page got %s %v, want %s", got.Data, got.Err, want)
			}
		})
		time.Sleep(time.Hour)
		if len(d.reads) > 0 {
			t.Errorf("%d reads more than were needed", len(d.reads))
		}
	})
}

// What a refresh by hand found reaches those who watch that pull request before the refresh is
// done, if it is something new.
func TestRefreshReachesTheWatch(t *testing.T) {
	refreshTest(t, func(read func() chan<- string, refresh func() <-chan struct{}, page func(string)) {
		read() <- "first"
		page("first")
		for _, found := range []struct{ title, shown string }{{"latest", "latest"}, {"latest", ""}, {"", ""}, {"newer", "newer"}} {
			done := refresh()
			read() <- found.title
			<-done
			page(found.shown)
		}
	})
}

// A refresh that is done while an older read is on its way reaches the pages, and the older
// answer does not replace it. Nor is it the last word: what that read may have been about is
// read again.
func TestRefreshDuringARead(t *testing.T) {
	refreshTest(t, func(read func() chan<- string, refresh func() <-chan struct{}, page func(string)) {
		older := read()
		done := refresh()
		read() <- "refreshed"
		<-done
		page("refreshed")
		older <- "from before the refresh"
		page("")
		read() <- "newer than the refresh"
		page("newer than the refresh")
	})
}

// A read that ends before that of the refresh may be the older or the newer of the two, so the
// refresh is not done before it has read again.
func TestRefreshEndsAfterARead(t *testing.T) {
	refreshTest(t, func(read func() chan<- string, refresh func() <-chan struct{}, page func(string)) {
		older := read()
		done := refresh()
		late := read()
		older <- "read meanwhile"
		page("read meanwhile")
		late <- "of the refresh"
		page("")
		read() <- "latest"
		<-done
		page("latest")
	})
}

// moved says that the pull request has another title.
type moved struct{}

// following is details that a change of the title concerns too.
type following struct {
	details
	bus *bus.Bus
}

func (f following) Changes(pageapi.PullRequestTarget) []Change {
	return []Change{On[moved](f.bus, nil)}
}

// summaries is pr.summary of the same pull request, which takes a moment.
type summaries struct {
	following
	title *atomic.Value
}

func (s summaries) Read(context.Context, pageapi.PullRequestTarget) (pageapi.PullRequest, error) {
	time.Sleep(20 * time.Millisecond)
	return titled(s.title.Load().(string)).Detail.Summary, nil
}

// What a refresh found comes to a page together with what else there shows the change. The read
// that the change itself has started is not waited for, since the refresh read after it as well.
func TestRefreshComesWithTheRest(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := following{details{reads: make(chan chan string, 10)}, bus.New()}
		var title atomic.Value
		title.Store("one")
		m := &Manager{log: slog.Default(),
			providers:  map[string]Provider{"pr.detail": Watched(pageapi.PRDetail, d), "pr.summary": Watched(pageapi.PRSummary, summaries{d, &title})},
			operations: map[string]pageapi.Operation{"pr.detail": pageapi.PRDetail.Operation, "pr.summary": pageapi.PRSummary.Operation}}
		ctx, leave := context.WithCancel(t.Context())
		w, err := m.WatchArtifactResources(ctx, "page")
		if err != nil {
			t.Fatal(err)
		}
		const target = `{"repo":"org/repo","number":12}`
		if err := m.ChangePageWatches("page", []PageWatch{{ID: 1, Resource: "pr.detail", ArgsJSON: target}, {ID: 2, Resource: "pr.summary", ArgsJSON: target}}, nil); err != nil {
			t.Fatal(err)
		}
		message := func(when string, want ...uint64) {
			t.Helper()
			synctest.Wait()
			var got []uint64
			for _, v := range w.Take() {
				if got = append(got, v.ID); !strings.Contains(string(v.Data), title.Load().(string)) {
					t.Errorf("%s: %d is %s, not of %q", when, v.ID, v.Data, title.Load())
				}
			}
			if !slices.Equal(got, want) {
				t.Errorf("%s: a message for %d, want %d", when, got, want)
			}
		}
		<-d.reads <- "one"
		time.Sleep(20 * time.Millisecond)
		message("at first", 1, 2)

		for _, last := range []string{"summary", "refresh"} {
			was := title.Load().(string)
			now := was + " and more"
			title.Store(now)
			bus.Publish(d.bus, moved{})
			change := <-d.reads // the read for the change
			go m.refreshing("pr.refresh", map[string]string{"repo-slug": "org/repo", "number": "12"})(ctx)
			refresh := <-d.reads
			if last == "summary" {
				refresh <- now
				message("once the refresh is done")
			}
			time.Sleep(20 * time.Millisecond)
			if last == "refresh" {
				message("once the summary is read")
				refresh <- now
			}
			message("once there are both, the "+last+" last", 1, 2)
			change <- was
			<-d.reads <- now
			message("after the read for the change")
		}
		leave()
	})
}
