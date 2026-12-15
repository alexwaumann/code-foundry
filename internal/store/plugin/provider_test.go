package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// touched is the event the fake provider below follows.
type touched struct{ branch string }

// fakeBranches provides pr.branch. A nil read returns the arguments.
type fakeBranches struct {
	bus  *bus.Bus
	read func(context.Context, pageapi.PRBranchArgs) (json.RawMessage, error)
}

func (f fakeBranches) Normalize(a *pageapi.PRBranchArgs) error {
	a.Repo = strings.ToLower(a.Repo)
	if strings.HasPrefix(a.Branch, "-") {
		return errors.New("expected a branch name")
	}
	return nil
}

func (f fakeBranches) Read(ctx context.Context, a pageapi.PRBranchArgs) (json.RawMessage, error) {
	if f.read != nil {
		return f.read(ctx, a)
	}
	return json.Marshal(a)
}

func (f fakeBranches) Changes(a pageapi.PRBranchArgs) []plugin.Change {
	return []plugin.Change{plugin.On(f.bus, func(e touched) bool { return e.branch == a.Branch })}
}

func withBranches(t *testing.T, read func(context.Context, pageapi.PRBranchArgs) (json.RawMessage, error)) *env {
	t.Helper()
	return newEnv(t, func(o *plugin.Options) {
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}}}
		o.Providers = []plugin.Provider{plugin.Watched(pageapi.PRBranch, fakeBranches{o.Bus, read})}
	})
}

const branchArgs = `{"repo":"o/r","branch":"topic"}`

func (e *env) touch(branch string) { bus.Publish(e.m.Bus(), touched{branch}) }

// numbered are reads that return 1, 2, 3 and so on.
func numbered(calls *atomic.Int32) func(context.Context, pageapi.PRBranchArgs) (json.RawMessage, error) {
	return func(context.Context, pageapi.PRBranchArgs) (json.RawMessage, error) {
		return json.RawMessage(fmt.Sprint(calls.Add(1))), nil
	}
}

func wantValue(t *testing.T, who string, ch <-chan plugin.ResourceSnapshot, want string) {
	t.Helper()
	if got := snapshot(t, ch); got.Err != nil || string(got.Data) != want {
		t.Fatalf("%s got %s %v, want %s", who, got.Data, got.Err, want)
	}
}

// branchPage is the mounted page's request to follow pr.branch.
func branchPage(q plugin.FrontendCall, args string) plugin.FrontendCall {
	q.Command, q.ReadOnly, q.ArgsJSON = "pr.branch", true, args
	return q
}

// The host checks a page's arguments against the declaration, and the provider what the
// declaration cannot say, for a plugin's page and any other trusted one alike.
func TestProviderArguments(t *testing.T) {
	e := withBranches(t, nil)
	board, _, _, call := e.frontendCalls()
	for _, tc := range []struct{ args, want, err string }{
		{`{"repo":"O/R","branch":"Topic"}`, `{"repo":"o/r","branch":"Topic"}`, ""},
		{`{"branch":"b","repo":"o/r"}`, `{"repo":"o/r","branch":"b"}`, ""},
		{`{"repo":"o/r"}`, "", `pr.branch needs "branch"`},
		{`{"repo":"o/r","branch":null}`, "", `invalid pr.branch argument "branch"`},
		{`{"repo":7,"branch":"b"}`, "", `invalid pr.branch argument "repo"`},
		{`{"repo":"o/r","branch":"b","Branch":"c"}`, "", `pr.branch does not accept "Branch"`},
		{`{"repo":"o/r","branch":"b","force":true}`, "", `pr.branch does not accept "force"`},
		{`{"repo":"o/r","branch":"-b"}`, "", "expected a branch name"},
		{"[]", "", "expected an argument object of at most 8 KiB"},
		{"null", "", "expected an argument object of at most 8 KiB"},
		{"", "", "expected an argument object of at most 8 KiB"},
		{`{"repo":"o/r","branch":"` + strings.Repeat("b", 8<<10) + `"}`, "", "expected an argument object of at most 8 KiB"},
	} {
		var want error
		if tc.err != "" {
			want = plugin.ErrInvalidArgument
		}
		if got := call(board, true, "pr.branch", tc.args, want); string(got.JSON) != tc.want {
			t.Errorf("%s in a plugin: %s", tc.args, got.JSON)
		}
		got := e.m.ReadArtifactResource(t.Context(), "pr.branch", tc.args)
		if string(got.Data) != tc.want || !errors.Is(got.Err, want) || tc.err != "" && got.Err.Error() != "invalid argument: "+tc.err {
			t.Errorf("%s: %s %v", tc.args, got.Data, got.Err)
		}
		if tc.err != "" && plugin.ReadErrorCode(got.Err) != pageapi.Invalid {
			t.Errorf("%s has the code %q", tc.args, plugin.ReadErrorCode(got.Err))
		}
	}
	// A declared enum has only its values.
	r := resources(t, func(context.Context, plugin.ResourceQuery) (json.RawMessage, error) {
		return json.RawMessage("{}"), nil
	})
	r.start()
	if got := r.m.ReadArtifactResource(t.Context(), "pr.reviewers", `{"repo":"o/r","number":1.5}`); !errors.Is(got.Err, plugin.ErrInvalidArgument) {
		t.Errorf("a fraction for a whole number: %v", got.Err)
	}
}

// Two allowed pages with the same arguments, however spelled, share one read. It goes on
// for the one that stays, and ends with the last: the request is canceled and the value
// gone.
func TestWatchIsShared(t *testing.T) {
	var calls atomic.Int32
	started, canceled := make(chan struct{}, 1), make(chan struct{})
	e := withBranches(t, func(ctx context.Context, a pageapi.PRBranchArgs) (json.RawMessage, error) {
		n := calls.Add(1)
		if n == 3 {
			started <- struct{}{}
			<-ctx.Done()
			close(canceled)
			return nil, ctx.Err()
		}
		return json.RawMessage(fmt.Sprint(n)), nil
	})
	board, _, _, _ := e.frontendCalls()
	ctx, leavePlugin := context.WithCancel(t.Context())
	defer leavePlugin()
	inPlugin, err := e.m.WatchFrontendResource(ctx, branchPage(board, `{"branch":"topic","repo":"O/R"}`))
	if err != nil {
		t.Fatal(err)
	}
	wantValue(t, "the plugin's page", inPlugin, "1")
	ctx, leaveFile := context.WithCancel(t.Context())
	defer leaveFile()
	inFile, err := e.m.WatchArtifactResource(ctx, "doc", "pr.branch", branchArgs)
	if err != nil {
		t.Fatal(err)
	}
	wantValue(t, "the trusted file", inFile, "1")

	leavePlugin()
	waitClosed(t, inPlugin)
	e.touch("topic")
	wantValue(t, "the page that stayed", inFile, "2")

	e.touch("topic")
	<-started
	leaveFile()
	waitClosed(t, inFile)
	select {
	case <-canceled:
	case <-time.After(3 * time.Second):
		t.Fatal("the request outlived the last page")
	}
	again, err := e.m.WatchArtifactResource(t.Context(), "doc", "pr.branch", branchArgs)
	if err != nil {
		t.Fatal(err)
	}
	wantValue(t, "a page that came later", again, "4")
}

// A page that may not read gets an error and no channel, while a value is there for others.
func TestWatchRefusedBeforeTheValue(t *testing.T) {
	var calls atomic.Int32
	e := withBranches(t, numbered(&calls))
	board, detail, _, _ := e.frontendCalls()
	board = branchPage(board, branchArgs)
	warm, err := e.m.WatchFrontendResource(t.Context(), board)
	if err != nil {
		t.Fatal(err)
	}
	wantValue(t, "the mounted page", warm, "1")

	refused := func(who string, ch <-chan plugin.ResourceSnapshot, err error) {
		t.Helper()
		if err == nil || ch != nil {
			t.Errorf("%s: channel %v, error %v", who, ch, err)
		}
	}
	for who, edit := range map[string]func(*plugin.FrontendCall){
		"an older version of the page": func(q *plugin.FrontendCall) { q.Version++ },
		"another page's document":      func(q *plugin.FrontendCall) { q.Binding = detail.Binding },
		"a page that is not there":     func(q *plugin.FrontendCall) { q.Instance = "demo/none" },
	} {
		q := board
		edit(&q)
		ch, err := e.m.WatchFrontendResource(t.Context(), q)
		refused(who, ch, err)
	}
	over, cancel := context.WithCancel(t.Context())
	cancel()
	ch, err := e.m.WatchArtifactResource(over, "doc", "pr.branch", branchArgs)
	refused("a file whose trust ended", ch, err)
	ch, err = e.m.WatchArtifactResource(t.Context(), "", "pr.branch", branchArgs)
	refused("a file without a document", ch, err)
	for range 16 {
		if _, err := e.m.WatchArtifactResource(t.Context(), "full", "pr.branch", branchArgs); err != nil {
			t.Fatal(err)
		}
	}
	ch, err = e.m.WatchArtifactResource(t.Context(), "full", "pr.branch", branchArgs)
	refused("a file over its limit", ch, err)

	if _, err := e.m.Disable(t.Context(), "demo"); err != nil {
		t.Fatal(err)
	}
	ch, err = e.m.WatchFrontendResource(t.Context(), board)
	refused("a plugin that was turned off", ch, err)
	waitClosed(t, warm)
	if calls.Load() != 1 {
		t.Errorf("%d reads, want the first alone", calls.Load())
	}
}

func TestWatchChangeDuringFirstRead(t *testing.T) {
	var calls atomic.Int32
	started, finish := make(chan struct{}), make(chan struct{})
	e := withBranches(t, func(context.Context, pageapi.PRBranchArgs) (json.RawMessage, error) {
		n := calls.Add(1)
		if n == 1 {
			close(started)
			<-finish
		}
		return json.RawMessage(fmt.Sprint(n)), nil
	})
	e.start()
	ch, err := e.m.WatchArtifactResource(t.Context(), "doc", "pr.branch", branchArgs)
	if err != nil {
		t.Fatal(err)
	}
	<-started
	e.touch("topic")
	close(finish)
	got := snapshot(t, ch)
	if string(got.Data) == "1" {
		got = snapshot(t, ch)
	}
	if string(got.Data) != "2" {
		t.Fatalf("the change was lost: %s %v", got.Data, got.Err)
	}
}

// A page that does not take its values finds the newest one, and holds up nobody.
func TestWatchSlowPage(t *testing.T) {
	var calls atomic.Int32
	e := withBranches(t, numbered(&calls))
	e.start()
	slow, err := e.m.WatchArtifactResource(t.Context(), "slow", "pr.branch", branchArgs)
	if err != nil {
		t.Fatal(err)
	}
	quick, err := e.m.WatchArtifactResource(t.Context(), "quick", "pr.branch", branchArgs)
	if err != nil {
		t.Fatal(err)
	}
	wantValue(t, "the quick page", quick, "1")
	for n := 2; n <= 5; n++ {
		e.touch("topic")
		wantValue(t, "the quick page", quick, fmt.Sprint(n))
	}
	wantValue(t, "the slow page", slow, "5")
}

// What a page is told about a failure: text for people, a code for the page.
func TestReadErrorCodes(t *testing.T) {
	var fail error
	var data json.RawMessage
	e := withBranches(t, func(context.Context, pageapi.PRBranchArgs) (json.RawMessage, error) { return data, fail })
	e.start()
	for _, tc := range []struct {
		name string
		err  error
		data string
		code pageapi.ErrorCode
		text string
	}{
		{"a provider's code", pageapi.Errorf(pageapi.Changed, "head changed"), "", pageapi.Changed, "failed precondition: head changed"},
		{"wrapped", fmt.Errorf("read: %w", pageapi.Errorf(pageapi.NotFound, "gone")), "", pageapi.NotFound, "failed precondition: read: gone"},
		{"out of time", context.DeadlineExceeded, "", pageapi.Unavailable, "failed precondition: context deadline exceeded"},
		{"anything else", errors.New("odd"), "", pageapi.Failed, "failed precondition: odd"},
		{"too large", nil, `"` + strings.Repeat("a", 2<<20) + `"`, pageapi.TooLarge, "failed precondition: resource exceeds 2 MiB"},
		{"not JSON", nil, "{", pageapi.Failed, "failed precondition: invalid resource response"},
	} {
		fail, data = tc.err, json.RawMessage(tc.data)
		got := e.m.ReadArtifactResource(t.Context(), "pr.branch", branchArgs)
		if got.Data != nil || got.Err == nil || got.Err.Error() != tc.text || plugin.ReadErrorCode(got.Err) != tc.code {
			t.Errorf("%s: %q %v", tc.name, plugin.ReadErrorCode(got.Err), got.Err)
		}
	}
}

// A full queue loses events, and any of them may have mattered: that is one change.
func TestOnAfterAFullQueue(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		b := bus.New()
		ctx, cancel := context.WithCancel(t.Context())
		var changes atomic.Int32
		busy := make(chan struct{})
		var once sync.Once
		plugin.On(b, func(e touched) bool {
			once.Do(func() { <-busy })
			return e.branch == "topic"
		})(ctx, func() { changes.Add(1) })
		want := func(n int32, when string) {
			t.Helper()
			synctest.Wait()
			if got := changes.Load(); got != n {
				t.Fatalf("%s: %d changes, want %d", when, got, n)
			}
		}
		bus.Publish(b, touched{"other"})
		synctest.Wait() // the subscriber is busy with it
		for range bus.DefaultBuffer {
			if bus.Publish(b, touched{"other"}) != 1 {
				t.Fatal("an event was not queued")
			}
		}
		if bus.Publish(b, touched{"topic"}) != 0 {
			t.Fatal("the event that matters was not dropped")
		}
		want(0, "while busy")
		close(busy)
		want(1, "after the drop")
		bus.Publish(b, touched{"other"})
		want(1, "after an event for another branch")
		bus.Publish(b, touched{"topic"})
		want(2, "after its own event")
		cancel()
		synctest.Wait()
		if bus.Publish(b, touched{"topic"}) != 0 {
			t.Fatal("still subscribed")
		}
	})
}

func TestEvery(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		var changes atomic.Int32
		plugin.Every(time.Minute)(ctx, func() { changes.Add(1) })
		time.Sleep(3*time.Minute + time.Second)
		cancel()
		time.Sleep(time.Hour)
		if got := changes.Load(); got != 3 {
			t.Fatalf("%d changes in three minutes", got)
		}
	})
}

// Each declared read has one provider; the daemon's own list is checked where it is made.
func TestCheckProviders(t *testing.T) {
	branch := plugin.Watched(pageapi.PRBranch, fakeBranches{})
	if err := plugin.CheckProviders([]plugin.Provider{branch}); err != nil {
		t.Error(err)
	}
	for want, providers := range map[string][]plugin.Provider{
		"pr.branch has no provider":                        nil,
		"two providers for pr.branch":                      {branch, branch},
		`a provider for "", which is not declared`:         {branch, plugin.Watched(pageapi.WatchOp[pageapi.PRBranchArgs]{}, fakeBranches{})},
		`a provider for "pr.other", which is not declared`: {branch, plugin.Watched(pageapi.WatchOp[pageapi.PRBranchArgs]{Operation: pageapi.Operation{Name: "pr.other"}}, fakeBranches{})},
	} {
		if err := plugin.CheckProviders(providers); err == nil || err.Error() != want {
			t.Errorf("got %v, want %s", err, want)
		}
	}
	e := newEnv(t, func(o *plugin.Options) { o.Providers = []plugin.Provider{branch, branch} })
	if _, err := plugin.New(e.opts); err == nil {
		t.Error("a manager with two providers for one read")
	}
}
