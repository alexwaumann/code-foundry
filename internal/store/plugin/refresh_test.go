package plugin

import (
	"context"
	"log/slog"
	"testing"
	"testing/synctest"
	"time"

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
