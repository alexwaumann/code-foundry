package plugin

import (
	"context"
	"log/slog"
	"testing"
	"testing/synctest"
	"time"

	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// details answers pr.detail with whatever it is given next.
type details struct {
	next  chan *v1.PullRequestDetail
	reads *int
}

func (details) Normalize(*pageapi.PullRequestTarget) error { return nil }
func (d details) Read(ctx context.Context, _ pageapi.PullRequestTarget) (*v1.GetPullRequestDetailResponse, error) {
	*d.reads++
	select {
	case v := <-d.next:
		return &v1.GetPullRequestDetailResponse{Detail: v}, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
func (details) Changes(pageapi.PullRequestTarget) []Change { return nil }

func titled(title string) *v1.PullRequestDetail {
	return &v1.PullRequestDetail{PullRequest: &v1.PullRequest{RepoSlug: "org/repo", Number: 12, Title: title}}
}

// refreshTest has a page that watches org/repo#12, whose first read waits. refresh starts a
// manual refresh, and what it returns ends it.
func refreshTest(t *testing.T, f func(d details, refresh func() func(any), next func(want *v1.PullRequestDetail))) {
	synctest.Test(t, func(t *testing.T) {
		d := details{next: make(chan *v1.PullRequestDetail), reads: new(int)}
		m := &Manager{log: slog.Default(), providers: map[string]Provider{"pr.detail": WatchedMessage(pageapi.PRDetail, d)}}
		refresh := func() func(any) {
			return m.refreshing("pr.refresh", map[string]string{"repo-slug": "org/repo", "number": "12"})
		}
		if refresh() != nil {
			t.Fatal("a refresh that nobody watches has somebody to tell")
		}
		r, err := m.open(m.providers["pr.detail"], pageCall{args: `{"repo":"org/repo","number":12}`})
		if err != nil {
			t.Fatal(err)
		}
		ch, err := m.resources.watch(t.Context(), r, resourceOwner{artifactDocument: "doc"}, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		f(d, refresh, func(want *v1.PullRequestDetail) {
			t.Helper()
			synctest.Wait()
			var got ResourceSnapshot
			select {
			case got = <-ch:
			default:
			}
			if want == nil {
				if got.Data != nil || got.Err != nil {
					t.Fatalf("the page got %s %v, want nothing", got.Data, got.Err)
				}
				return
			}
			raw, err := ProtoJSON(&v1.GetPullRequestDetailResponse{Detail: want})
			if err != nil {
				t.Fatal(err)
			}
			if got.Err != nil || string(got.Data) != string(raw) {
				t.Fatalf("the page got %s %v, want %s", got.Data, got.Err, raw)
			}
		})
	})
}

// A refresh by hand reaches those who watch that pull request at once, as a read would
// write it, if it worked and they have nothing newer.
func TestRefreshReachesTheWatch(t *testing.T) {
	refreshTest(t, func(d details, refresh func() func(any), next func(*v1.PullRequestDetail)) {
		d.next <- titled("first")
		next(titled("first"))
		other := titled("another repository")
		other.PullRequest.RepoSlug = "org/other"
		number := titled("another number")
		number.PullRequest.Number = 11
		failed := proto.CloneOf(titled("from before"))
		failed.LastError = "offline"
		for _, result := range []any{nil, titled("first").PullRequest, (*v1.PullRequestDetail)(nil), other, number, failed} {
			refresh()(result)
			next(nil)
		}
		refresh()(titled("latest"))
		next(titled("latest"))
		refresh()(titled("latest"))
		next(nil)

		// Two that overlap: the first to end may have the newer value.
		one, two := refresh(), refresh()
		one(titled("one"))
		next(titled("one"))
		two(titled("two"))
		next(nil)
		if *d.reads != 1 {
			t.Errorf("%d reads", *d.reads)
		}
	})
}

// A refresh that ends while an older read is on its way reaches the pages, and the older
// answer does not replace it. Nor is it the last word: what that read may have been about is
// read again.
func TestRefreshDuringARead(t *testing.T) {
	refreshTest(t, func(d details, refresh func() func(any), next func(*v1.PullRequestDetail)) {
		synctest.Wait()
		refresh()(titled("refreshed"))
		next(titled("refreshed"))
		d.next <- titled("from before the refresh")
		next(nil)
		if *d.reads != 2 {
			t.Fatalf("%d reads, want another after the refresh", *d.reads)
		}
		d.next <- titled("newer than the refresh")
		next(titled("newer than the refresh"))
		time.Sleep(time.Hour)
		if *d.reads != 2 {
			t.Errorf("%d reads, want no more", *d.reads)
		}
	})
}

// A refresh that starts before a read and ends after it does not replace what was read.
func TestRefreshEndsAfterARead(t *testing.T) {
	refreshTest(t, func(d details, refresh func() func(any), next func(*v1.PullRequestDetail)) {
		synctest.Wait()
		late := refresh()
		d.next <- titled("read meanwhile")
		next(titled("read meanwhile"))
		late(titled("from before the read"))
		next(nil)
	})
}
