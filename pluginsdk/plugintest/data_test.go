package plugintest_test

import (
	"context"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/plugintest"
)

var branch = pageapi.PRBranchArgs{Repo: "o/r", Branch: "topic"}

func pullRequests(title, state string) pageapi.BranchPullRequests {
	return pageapi.BranchPullRequests{PullRequests: []pageapi.PullRequest{{Number: 7, Title: title, Head: pageapi.PullRequestHead{SHA: state}}}}
}

// host runs a plugin that does nothing, and gives both ends.
func host(t *testing.T, opts plugintest.Options) (*pluginsdk.Host, *plugintest.Host) {
	t.Helper()
	var sdk *pluginsdk.Host
	fake := plugintest.Start(t, pluginsdk.Plugin{Init: func(_ context.Context, h *pluginsdk.Host) error {
		sdk = h
		return nil
	}}, opts)
	return sdk, fake
}

func next[R any](t *testing.T, updates <-chan pluginsdk.Update[R]) pluginsdk.Update[R] {
	t.Helper()
	select {
	case u, ok := <-updates:
		if !ok {
			t.Fatal("the watch is over")
		}
		return u
	case <-time.After(5 * time.Second):
		t.Fatal("no update")
	}
	panic("unreachable")
}

func TestReadData(t *testing.T) {
	h, _ := host(t, plugintest.Options{Data: []plugintest.Data{
		plugintest.DataOf(pageapi.PRBranch, branch, pullRequests("First", "abc")),
		plugintest.DataError(pageapi.PRDetail, pageapi.PullRequestTarget{Repo: "o/r", Number: 8}, pageapi.Unavailable, "offline"),
	}})
	ctx := context.Background()
	for name, tc := range map[string]struct {
		paths      []string
		title, sha string
		code       pageapi.ErrorCode
	}{
		"whole":        {title: "First", sha: "abc"},
		"a field":      {paths: []string{"pullRequests.title"}, title: "First"},
		"a whole list": {paths: []string{"pullRequests"}, title: "First", sha: "abc"},
		"no such path": {paths: []string{"pullRequests.titel"}, code: pageapi.Invalid},
	} {
		t.Run(name, func(t *testing.T) {
			got, err := pluginsdk.Read(ctx, h, pageapi.PRBranch, branch, tc.paths...)
			if pageapi.CodeOf(err) != tc.code {
				t.Fatalf("%v", err)
			}
			if err == nil && (got.PullRequests[0].Title != tc.title || got.PullRequests[0].Head.SHA != tc.sha) {
				t.Errorf("%+v", got.PullRequests[0])
			}
		})
	}
	if _, err := pluginsdk.Read(ctx, h, pageapi.PRDetail, pageapi.PullRequestTarget{Repo: "o/r", Number: 8}); pageapi.CodeOf(err) != pageapi.Unavailable || err.Error() != "offline" {
		t.Errorf("a failed read: %v", err)
	}
	if _, err := pluginsdk.Read(ctx, h, pageapi.PRDetail, pageapi.PullRequestTarget{Repo: "o/r", Number: 9}); pageapi.CodeOf(err) != pageapi.NotFound {
		t.Errorf("a read that the test gave nothing for: %v", err)
	}
	if _, err := pluginsdk.Read(ctx, h, pageapi.FileURL, pageapi.FileTarget{Path: "/a"}); pageapi.CodeOf(err) != pageapi.Invalid {
		t.Errorf("a read for open pages: %v", err)
	}
}

func TestWatchData(t *testing.T) {
	h, fake := host(t, plugintest.Options{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	titles, err := pluginsdk.Watch(ctx, h, pageapi.PRBranch, branch, "pullRequests.title")
	if err != nil {
		t.Fatal(err)
	}
	if u := next(t, titles); pageapi.CodeOf(u.Err) != pageapi.NotFound {
		t.Fatalf("nothing is there yet: %+v", u)
	}
	fake.SetData(plugintest.DataOf(pageapi.PRBranch, branch, pullRequests("First", "abc")))
	if u := next(t, titles); u.Err != nil || u.Value.PullRequests[0].Title != "First" || u.Value.PullRequests[0].Head.SHA != "" {
		t.Fatalf("%+v", u)
	}
	// Another commit is nothing to a watch of titles, so what comes next is the next title.
	fake.SetData(plugintest.DataOf(pageapi.PRBranch, branch, pullRequests("First", "def")))
	fake.SetData(plugintest.DataOf(pageapi.PRBranch, branch, pullRequests("Second", "def")))
	if u := next(t, titles); u.Value.PullRequests[0].Title != "Second" {
		t.Fatalf("%+v", u)
	}
	// A failure leaves the value, unless it says that there is none. A read never has both.
	fake.SetData(plugintest.DataError(pageapi.PRBranch, branch, pageapi.Unavailable, "offline"))
	if u := next(t, titles); pageapi.CodeOf(u.Err) != pageapi.Unavailable || !u.Kept || u.Value.PullRequests[0].Title != "Second" || u.Value.PullRequests[0].Head.SHA != "" {
		t.Fatalf("offline: %+v", u)
	}
	if v, err := pluginsdk.Read(ctx, h, pageapi.PRBranch, branch); pageapi.CodeOf(err) != pageapi.Unavailable || len(v.PullRequests) > 0 {
		t.Fatalf("a read offline: %+v %v", v, err)
	}
	fake.SetData(plugintest.DataError(pageapi.PRBranch, branch, pageapi.NotFound, "gone"))
	if u := next(t, titles); pageapi.CodeOf(u.Err) != pageapi.NotFound || u.Kept || len(u.Value.PullRequests) > 0 {
		t.Fatalf("gone: %+v", u)
	}
	fake.SetData(plugintest.DataError(pageapi.PRBranch, branch, pageapi.Unavailable, "offline"))
	if u := next(t, titles); pageapi.CodeOf(u.Err) != pageapi.Unavailable || u.Kept || len(u.Value.PullRequests) > 0 {
		t.Fatalf("offline after it was gone: %+v", u)
	}
	if w := fake.DataWatches(); len(w) != 1 || w[0].Resource != "pr.branch" {
		t.Fatalf("the plugin watches %+v", w)
	}
	cancel()
	for range titles {
	}
	fake.WaitFor(5*time.Second, func(h *plugintest.Host) bool { return len(h.DataWatches()) == 0 })
	if _, err := pluginsdk.Watch(context.Background(), h, pageapi.PRBranch, branch, "nope"); pageapi.CodeOf(err) != pageapi.Invalid {
		t.Errorf("an unknown path: %v", err)
	}
}

// TestWatchSlowReceiver: one who does not receive holds up nobody and still gets the newest.
func TestWatchSlowReceiver(t *testing.T) {
	h, fake := host(t, plugintest.Options{Data: []plugintest.Data{plugintest.DataOf(pageapi.PRBranch, branch, pullRequests("0", ""))}})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	slow, err := pluginsdk.Watch(ctx, h, pageapi.PRBranch, branch)
	if err != nil {
		t.Fatal(err)
	}
	quick, err := pluginsdk.Watch(ctx, h, pageapi.PRBranch, branch)
	if err != nil {
		t.Fatal(err)
	}
	next(t, quick)
	for _, title := range []string{"1", "2", "3"} {
		fake.SetData(plugintest.DataOf(pageapi.PRBranch, branch, pullRequests(title, "")))
		if u := next(t, quick); u.Value.PullRequests[0].Title != title {
			t.Fatalf("%+v, want %s", u, title)
		}
	}
	// The slow one may still be on its way to the newest when the quick one has it.
	for next(t, slow).Value.PullRequests[0].Title != "3" {
	}
}

// TestWatchInInit: Init may wait for a watch's first value, though Serve holds back every
// event until it returns.
func TestWatchInInit(t *testing.T) {
	got := make(chan string, 1)
	fake := plugintest.Start(t, pluginsdk.Plugin{Init: func(ctx context.Context, h *pluginsdk.Host) error {
		updates, err := pluginsdk.Watch(ctx, h, pageapi.PRBranch, branch)
		if err != nil {
			return err
		}
		got <- (<-updates).Value.PullRequests[0].Title
		return nil
	}}, plugintest.Options{Data: []plugintest.Data{plugintest.DataOf(pageapi.PRBranch, branch, pullRequests("First", ""))}})
	select {
	case title := <-got:
		if title != "First" {
			t.Error(title)
		}
	default:
		t.Error("Init did not get a value")
	}
	fake.Close()
}

// TestWatchEndsWithHost: the host going away closes the channel.
func TestWatchEndsWithHost(t *testing.T) {
	h, fake := host(t, plugintest.Options{Data: []plugintest.Data{plugintest.DataOf(pageapi.PRBranch, branch, pullRequests("First", ""))}})
	updates, err := pluginsdk.Watch(context.Background(), h, pageapi.PRBranch, branch)
	if err != nil {
		t.Fatal(err)
	}
	next(t, updates)
	_ = fake.Shutdown(context.Background())
	for range updates {
	}
	if _, err := pluginsdk.Read(context.Background(), h, pageapi.PRBranch, branch); pageapi.CodeOf(err) != pageapi.Unavailable {
		t.Errorf("a read without a host: %v", err)
	}
}
