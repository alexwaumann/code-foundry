package plugin_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/slowread"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// These tests hold the host to its contract with operations of their own, whatever
// pluginsdk/pageapi declares.

// onBranchArgs name a branch, as pr.list's do.
type onBranchArgs struct {
	Repo   string `json:"repo" doc:"owner/name"`
	Branch string `json:"branch" doc:"The head branch."`
}

// value is what their reads return.
type value struct {
	N    int32  `json:"n,omitempty"`
	Text string `json:"text,omitempty"`
}

var (
	// onBranch is a watch, of anything a page names.
	onBranch = pageapi.NewWatch[onBranchArgs, value]("test.branch", pageapi.AnyPage)
	// onThread is a watch of one thread.
	onThread = pageapi.NewWatch[threadArgs, value]("test.thread", pageapi.LinkedThread)
	// anyThread is a watch of a thread that a page names, or else of its tab's.
	anyThread = pageapi.NewWatch[threadArgs, value]("test.any-thread", pageapi.AnyPage)
	// byDefault is a watch of a number that a page names, or else of its tab's thread.
	byDefault = pageapi.NewWatch[defaultArgs, value]("test.default", pageapi.AnyPage)
	// once is a read that cannot be watched.
	once = pageapi.NewRead[moodArgs, value]("test.mood", pageapi.AnyPage)
)

type threadArgs struct {
	Note string `json:"note,omitempty"`
	pageapi.OnThread
}

type defaultArgs struct {
	Number int32          `json:"number,omitempty"`
	Thread pageapi.Thread `json:"thread,omitempty"`
}

type moodArgs struct {
	Mood  mood   `json:"mood"`
	Times int32  `json:"times,omitempty"`
	Limit *int32 `json:"limit,omitempty"`
	Then  mood   `json:"then,omitempty"`
	In    *room  `json:"in,omitempty"`
}

type room struct {
	Light mood `json:"light,omitempty"`
}

type mood string

func (mood) Values() []string { return []string{"calm", "loud"} }

// touched is the event the fake providers follow.
type touched struct{ branch string }

// fake is a provider made of functions. The zero one accepts everything, returns the
// arguments as text and never changes.
type fake[A any] struct {
	normalize func(*A) error
	read      func(context.Context, A) (value, error)
	changes   func(A) []plugin.Change
}

func (f fake[A]) Normalize(a *A) error {
	if f.normalize == nil {
		return nil
	}
	return f.normalize(a)
}

func (f fake[A]) Read(ctx context.Context, a A) (value, error) {
	if f.read != nil {
		return f.read(ctx, a)
	}
	raw, err := json.Marshal(a)
	return value{Text: string(raw)}, err
}

func (f fake[A]) Changes(a A) []plugin.Change {
	if f.changes == nil {
		return nil
	}
	return f.changes(a)
}

// testOps is an environment whose pages have the operations of these providers, and no
// others.
func testOps(t *testing.T, providers func(*bus.Bus) []plugin.Provider) *env {
	t.Helper()
	return newEnv(t, func(o *plugin.Options) {
		o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}, "s-2": {ID: "s-2"}}}
		o.Providers = providers(o.Bus)
		for _, p := range o.Providers {
			o.Operations = append(o.Operations, p.Operation())
		}
	})
}

type branchRead = func(context.Context, onBranchArgs) (value, error)

// withBranches has test.branch, which follows touched.
func withBranches(t *testing.T, read branchRead) *env {
	t.Helper()
	return testOps(t, func(b *bus.Bus) []plugin.Provider {
		return []plugin.Provider{plugin.Watched(onBranch, fake[onBranchArgs]{
			normalize: func(a *onBranchArgs) error {
				a.Repo = strings.ToLower(a.Repo)
				if strings.HasPrefix(a.Branch, "-") {
					return errors.New("expected a branch name")
				}
				return nil
			},
			read: read,
			changes: func(a onBranchArgs) []plugin.Change {
				return []plugin.Change{plugin.On(b, func(e touched) bool { return e.branch == a.Branch })}
			},
		})}
	})
}

const branchArgs = `{"repo":"o/r","branch":"topic"}`

func (e *env) touch(branch string) int { return bus.Publish(e.m.Bus(), touched{branch}) }

// numbered are reads that return 1, 2, 3 and so on.
func numbered(calls *atomic.Int32) branchRead {
	return func(context.Context, onBranchArgs) (value, error) { return value{N: calls.Add(1)}, nil }
}

func (e *env) follow(ctx context.Context, name, args string) <-chan plugin.ResourceSnapshot {
	e.t.Helper()
	ch, err := e.m.WatchData(ctx, plugin.DataCall{Resource: name, Args: args})
	if err != nil {
		e.t.Fatal(err)
	}
	return ch
}

func wantValue(t *testing.T, who string, ch <-chan plugin.ResourceSnapshot, n int32) {
	t.Helper()
	if got := snapshot(t, ch); got.Err != nil || string(got.Data) != fmt.Sprintf(`{"n":%d}`, n) {
		t.Fatalf("%s got %s %v, want %d", who, got.Data, got.Err, n)
	}
}

func wantFailure(t *testing.T, got plugin.ResourceSnapshot, code pageapi.ErrorCode, text string) {
	t.Helper()
	if got.Data != nil || got.Err == nil || plugin.ReadErrorCode(got.Err) != code || !strings.HasSuffix(got.Err.Error(), text) {
		t.Fatalf("got %s %v (%s), want %s: %s", got.Data, got.Err, plugin.ReadErrorCode(got.Err), code, text)
	}
}

// wantKept is wantFailure for a watch that still has the value of before.
func wantKept(t *testing.T, got plugin.ResourceSnapshot, data string, code pageapi.ErrorCode, text string) {
	t.Helper()
	if string(got.Data) != data {
		t.Fatalf("kept %s, want %s", got.Data, data)
	}
	got.Data = nil
	wantFailure(t, got, code, text)
}

// following is the mounted page's request to follow an operation.
func following(q plugin.FrontendCall, name, args string) plugin.FrontendCall {
	q.Command, q.ReadOnly, q.ArgsJSON = name, true, args
	return q
}

// The host checks a page's arguments against the declaration, and the provider what the
// declaration cannot say, for a plugin's page and any other trusted one alike.
func TestProviderArguments(t *testing.T) {
	e := testOps(t, func(*bus.Bus) []plugin.Provider {
		return []plugin.Provider{
			plugin.Watched(onBranch, fake[onBranchArgs]{normalize: func(a *onBranchArgs) error {
				a.Repo = strings.ToLower(a.Repo)
				if a.Branch == "-b" {
					return errors.New("expected a branch name")
				}
				return nil
			}}),
			plugin.OneShot(once, fake[moodArgs]{}),
		}
	})
	board, _, _, call := e.frontendCalls()
	for _, tc := range []struct{ name, args, want, err string }{
		{"test.branch", `{"repo":"O/R","branch":"Topic"}`, `{"repo":"o/r","branch":"Topic"}`, ""},
		{"test.branch", `{"branch":"b","repo":"o/r"}`, `{"repo":"o/r","branch":"b"}`, ""},
		{"test.branch", `{"repo":"o/r"}`, "", `test.branch needs "branch"`},
		{"test.branch", `{"repo":"o/r","branch":null}`, "", `invalid test.branch argument "branch"`},
		{"test.branch", `{"repo":7,"branch":"b"}`, "", `invalid test.branch argument "repo"`},
		{"test.branch", `{"repo":"o/r","branch":"b","Branch":"c"}`, "", `test.branch does not accept "Branch"`},
		{"test.branch", `{"repo":"o/r","branch":"b","force":true}`, "", `test.branch does not accept "force"`},
		{"test.branch", `{"repo":"o/r","branch":"-b"}`, "", "expected a branch name"},
		{"test.branch", "[]", "", "the arguments are not a JSON object"},
		{"test.branch", "null", "", "the arguments are not a JSON object"},
		{"test.branch", "", "", "the arguments are not valid JSON"},
		{"test.branch", "{repo", "", "the arguments are not valid JSON"},
		{"test.branch", `{"repo":"o/r","branch":"` + strings.Repeat("b", 8<<10) + `"}`, "", "expected an argument object of at most 8 KiB"},
		{"test.mood", `{"mood":"loud","times":2}`, `{"mood":"loud","times":2}`, ""},
		{"test.mood", `{"mood":"angry"}`, "", `invalid test.mood argument "mood": expected one of ["calm" "loud"]`},
		{"test.mood", `{"mood":""}`, "", `invalid test.mood argument "mood": expected one of ["calm" "loud"]`},
		// The choice of a page's empty option is none.
		{"test.mood", `{"mood":"loud","then":"","in":{"light":""}}`, `{"mood":"loud","in":{}}`, ""},
		{"test.mood", `{"mood":"loud","then":" "}`, "", `invalid test.mood argument "then": expected one of ["calm" "loud"]`},
		{"test.mood", `{"mood":"loud","times":1.5}`, "", `invalid test.mood argument "times"`},
		// A number that may be left out can still be zero.
		{"test.mood", `{"mood":"loud","limit":0}`, `{"mood":"loud","limit":0}`, ""},
		{"test.mood", `{"mood":"loud","limit":null}`, "", `invalid test.mood argument "limit"`},
		{"test.mood", `{"mood":"loud","limit":"5"}`, "", `invalid test.mood argument "limit"`},
	} {
		var want error
		text := tc.want
		if tc.err != "" {
			want = plugin.ErrInvalidArgument
		} else {
			raw, _ := json.Marshal(value{Text: tc.want})
			text = string(raw)
		}
		if got := call(board, true, tc.name, tc.args, want); string(got.JSON) != text {
			t.Errorf("%s in a plugin: %s", tc.args, got.JSON)
		}
		got := e.m.ReadArtifactResource(t.Context(), tc.name, tc.args)
		if string(got.Data) != text || !errors.Is(got.Err, want) || tc.err != "" && got.Err.Error() != "invalid argument: "+tc.err {
			t.Errorf("%s: %s %v", tc.args, got.Data, got.Err)
		}
		if tc.err != "" && plugin.ReadErrorCode(got.Err) != pageapi.Invalid {
			t.Errorf("%s has the code %q", tc.args, plugin.ReadErrorCode(got.Err))
		}
	}
	board = following(board, "test.mood", `{"mood":"calm"}`)
	if _, err := e.pageWatch(t.Context(), board); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Errorf("watched a one-shot read: %v", err)
	}
	if _, err := e.fileWatch(t.Context(), "test.mood", board.ArgsJSON); !errors.Is(err, plugin.ErrInvalidArgument) {
		t.Errorf("watched a one-shot read from a file: %v", err)
	}
}

// An operation on a thread gets the thread among its arguments: the tab's for a plugin's
// page, which names another only where any page may, and the one that a trusted file names. Pages of one
// thread share a read and pages of two never do.
func TestProviderOfAThread(t *testing.T) {
	var reads atomic.Int32
	e := testOps(t, func(*bus.Bus) []plugin.Provider {
		return []plugin.Provider{
			plugin.Watched(onThread, fake[threadArgs]{read: func(_ context.Context, a threadArgs) (value, error) {
				reads.Add(1)
				return value{Text: string(a.Thread) + a.Note}, nil
			}}),
			plugin.Watched(anyThread, fake[threadArgs]{read: func(_ context.Context, a threadArgs) (value, error) {
				reads.Add(1)
				return value{Text: "any " + string(a.Thread)}, nil
			}}),
			plugin.Watched(byDefault, fake[defaultArgs]{
				normalize: func(a *defaultArgs) error {
					if a.Number != 0 {
						a.Thread = "" // whoever asks
					} else if a.Thread == "" {
						return errors.New("give a number")
					}
					return nil
				},
				read: func(_ context.Context, a defaultArgs) (value, error) {
					reads.Add(1)
					return value{N: a.Number, Text: string(a.Thread)}, nil
				},
			}),
		}
	})
	board, one, _, call := e.frontendCalls()
	two, _ := e.openPage("detail", "s-2")
	inPlugin := func(q plugin.FrontendCall) func(string, string) (<-chan plugin.ResourceSnapshot, error) {
		return func(name, args string) (<-chan plugin.ResourceSnapshot, error) {
			return e.pageWatch(t.Context(), following(q, name, args))
		}
	}
	inFile := func(name, args string) (<-chan plugin.ResourceSnapshot, error) {
		return e.fileWatch(t.Context(), name, args)
	}
	for i, tc := range []struct {
		who        string
		watch      func(name, args string) (<-chan plugin.ResourceSnapshot, error)
		name, args string
		want       string
		reads      int32 // in all, after this one
		err        string
	}{
		{"a plugin's page", inPlugin(one), "test.thread", `{}`, `{"text":"s-1"}`, 1, ""},
		{"a page of another thread", inPlugin(two), "test.thread", `{}`, `{"text":"s-2"}`, 2, ""},
		{"a file that names the first", inFile, "test.thread", `{"thread":"s-1"}`, `{"text":"s-1"}`, 2, ""},
		{"a file that names the second", inFile, "test.thread", `{"thread":"s-2"}`, `{"text":"s-2"}`, 2, ""},
		{"a plugin's page with more to say", inPlugin(one), "test.thread", `{"note":"!"}`, `{"text":"s-1!"}`, 3, ""},
		{"a plugin's page that names a thread", inPlugin(one), "test.thread", `{"thread":"s-2"}`, "", 3, `test.thread does not accept "thread"`},
		{"a page without a thread", inPlugin(board), "test.thread", `{}`, "", 3, `this page cannot run "test.thread"`},
		{"a file that names none", inFile, "test.thread", `{}`, "", 3, "test.thread needs a thread"},
		{"a file that names nothing", inFile, "test.thread", `{"thread":""}`, "", 3, "test.thread needs a thread"},

		{"a page's default", inPlugin(one), "test.default", `{}`, `{"text":"s-1"}`, 4, ""},
		{"another page's default", inPlugin(two), "test.default", `{}`, `{"text":"s-2"}`, 5, ""},
		{"a number", inPlugin(one), "test.default", `{"number":7}`, `{"n":7}`, 6, ""},
		{"the number from another thread", inPlugin(two), "test.default", `{"number":7}`, `{"n":7}`, 6, ""},
		{"the number without a thread", inPlugin(board), "test.default", `{"number":7}`, `{"n":7}`, 6, ""},
		{"the number from a file", inFile, "test.default", `{"number":7}`, `{"n":7}`, 6, ""},
		{"no default without a thread", inPlugin(board), "test.default", `{}`, "", 6, "give a number"},
		{"no default for a file", inFile, "test.default", `{}`, "", 6, "give a number"},
		{"a file that names a default", inFile, "test.default", `{"thread":"s-1"}`, "", 6, `test.default does not accept "thread"`},
		{"a page that names a default", inPlugin(one), "test.default", `{"thread":"s-2"}`, "", 6, `test.default does not accept "thread"`},

		{"the tab's of any thread", inPlugin(one), "test.any-thread", `{}`, `{"text":"any s-1"}`, 7, ""},
		{"the tab's by its name", inPlugin(one), "test.any-thread", `{"thread":"s-1"}`, `{"text":"any s-1"}`, 7, ""},
		{"another one than the tab's", inPlugin(one), "test.any-thread", `{"thread":"s-2"}`, `{"text":"any s-2"}`, 8, ""},
		{"one without a tab's", inPlugin(board), "test.any-thread", `{"thread":"s-2"}`, `{"text":"any s-2"}`, 8, ""},
		{"one from a file", inFile, "test.any-thread", `{"thread":"s-2"}`, `{"text":"any s-2"}`, 8, ""},
		{"none without a tab's", inPlugin(board), "test.any-thread", `{}`, "", 8, "test.any-thread needs a thread"},
		{"none from a file", inFile, "test.any-thread", `{}`, "", 8, "test.any-thread needs a thread"},
	} {
		ch, err := tc.watch(tc.name, tc.args)
		if tc.err != "" {
			if ch != nil || err == nil || !strings.HasSuffix(err.Error(), tc.err) {
				t.Errorf("%d %s: %v", i, tc.who, err)
			}
			continue
		}
		if err != nil {
			t.Errorf("%d %s: %v", i, tc.who, err)
			continue
		}
		if got := snapshot(t, ch); string(got.Data) != tc.want || reads.Load() != tc.reads {
			t.Errorf("%d %s: %s %v after %d reads, want %s after %d", i, tc.who, got.Data, got.Err, reads.Load(), tc.want, tc.reads)
		}
	}
	// A single read has the same arguments.
	if got := call(two, true, "test.thread", `{}`, nil); string(got.JSON) != `{"text":"s-2"}` {
		t.Errorf("a plugin's read: %s", got.JSON)
	}
	if got := e.m.ReadArtifactResource(t.Context(), "test.thread", `{"thread":"s-1"}`); string(got.Data) != `{"text":"s-1"}` {
		t.Errorf("a file's read: %s %v", got.Data, got.Err)
	}
	call(one, true, "test.thread", `{"thread":"s-2"}`, plugin.ErrInvalidArgument)
}

// Two allowed pages with the same arguments, however spelled, share one read. It goes on
// for the one that stays, and ends with the last: the request is canceled and the value
// gone.
func TestWatchIsShared(t *testing.T) {
	var calls atomic.Int32
	started, canceled := make(chan struct{}, 1), make(chan struct{})
	e := withBranches(t, func(ctx context.Context, a onBranchArgs) (value, error) {
		n := calls.Add(1)
		if n == 3 {
			started <- struct{}{}
			<-ctx.Done()
			close(canceled)
			return value{}, ctx.Err()
		}
		return value{N: n}, nil
	})
	board, _, _, _ := e.frontendCalls()
	ctx, leavePlugin := context.WithCancel(t.Context())
	defer leavePlugin()
	inPlugin, err := e.pageWatch(ctx, following(board, "test.branch", `{"branch":"topic","repo":"O/R"}`))
	if err != nil {
		t.Fatal(err)
	}
	wantValue(t, "the plugin's page", inPlugin, 1)
	ctx, leaveFile := context.WithCancel(t.Context())
	defer leaveFile()
	inFile := e.follow(ctx, "test.branch", branchArgs)
	wantValue(t, "the trusted file", inFile, 1)

	leavePlugin()
	waitClosed(t, inPlugin)
	e.touch("topic")
	wantValue(t, "the page that stayed", inFile, 2)

	e.touch("topic")
	<-started
	leaveFile()
	waitClosed(t, inFile)
	select {
	case <-canceled:
	case <-time.After(3 * time.Second):
		t.Fatal("the request outlived the last page")
	}
	wantValue(t, "a page that came later", e.follow(t.Context(), "test.branch", branchArgs), 4)
}

// A page that may not read gets an error and no channel, while a value is there for others.
func TestWatchRefusedBeforeTheValue(t *testing.T) {
	var calls atomic.Int32
	e := withBranches(t, numbered(&calls))
	board, detail, _, _ := e.frontendCalls()
	board = following(board, "test.branch", branchArgs)
	warm, err := e.pageWatch(t.Context(), board)
	if err != nil {
		t.Fatal(err)
	}
	wantValue(t, "the mounted page", warm, 1)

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
		ch, err := e.pageWatch(t.Context(), q)
		refused(who, ch, err)
	}
	over, cancel := context.WithCancel(t.Context())
	cancel()
	ch, err := e.fileWatch(over, "test.branch", branchArgs)
	refused("a file whose trust ended", ch, err)

	if _, err := e.m.Disable(t.Context(), "demo"); err != nil {
		t.Fatal(err)
	}
	ch, err = e.pageWatch(t.Context(), board)
	refused("a plugin that was turned off", ch, err)
	waitClosed(t, warm)
	if calls.Load() != 1 {
		t.Errorf("%d reads, want the first alone", calls.Load())
	}
}

func TestWatchChangeDuringFirstRead(t *testing.T) {
	var calls atomic.Int32
	started, finish := make(chan struct{}), make(chan struct{})
	e := withBranches(t, func(context.Context, onBranchArgs) (value, error) {
		n := calls.Add(1)
		if n == 1 {
			close(started)
			<-finish
		}
		return value{N: n}, nil
	})
	e.start()
	ch := e.follow(t.Context(), "test.branch", branchArgs)
	<-started
	e.touch("topic")
	close(finish)
	got := snapshot(t, ch)
	if string(got.Data) == `{"n":1}` {
		got = snapshot(t, ch)
	}
	if string(got.Data) != `{"n":2}` {
		t.Fatalf("the change was lost: %s %v", got.Data, got.Err)
	}
}

// A page that does not take its values finds the newest one, and holds up nobody.
func TestWatchSlowPage(t *testing.T) {
	var calls atomic.Int32
	e := withBranches(t, numbered(&calls))
	e.start()
	slow, quick := e.follow(t.Context(), "test.branch", branchArgs), e.follow(t.Context(), "test.branch", branchArgs)
	wantValue(t, "the quick page", quick, 1)
	for n := int32(2); n <= 5; n++ {
		e.touch("topic")
		wantValue(t, "the quick page", quick, n)
	}
	wantValue(t, "the slow page", slow, 5)
}

// What a page is told about a failure: text for people, a code for the page.
func TestReadErrorCodes(t *testing.T) {
	var fail, refuse error
	var data value
	e := testOps(t, func(*bus.Bus) []plugin.Provider {
		return []plugin.Provider{plugin.Watched(onBranch, fake[onBranchArgs]{
			normalize: func(*onBranchArgs) error { return refuse },
			read:      func(context.Context, onBranchArgs) (value, error) { return data, fail },
		})}
	})
	e.start()
	for _, tc := range []struct {
		name         string
		refuse, fail error
		data         value
		code         pageapi.ErrorCode
		text         string
	}{
		{"a provider's code", nil, pageapi.Errorf(pageapi.Changed, "head changed"), value{}, pageapi.Changed, "failed precondition: head changed"},
		{"wrapped", nil, fmt.Errorf("read: %w", pageapi.Errorf(pageapi.NotFound, "gone")), value{}, pageapi.NotFound, "failed precondition: read: gone"},
		{"out of time", nil, context.DeadlineExceeded, value{}, pageapi.Timeout, "failed precondition: context deadline exceeded"},
		{"anything else", nil, errors.New("odd"), value{}, pageapi.Failed, "failed precondition: odd"},
		{"too large", nil, nil, value{Text: strings.Repeat("a", 2<<20)}, pageapi.TooLarge, "failed precondition: resource exceeds 2 MiB"},
		{"wrong arguments", errors.New("no such branch name"), nil, value{}, pageapi.Invalid, "invalid argument: no such branch name"},
		{"arguments with a code", pageapi.Errorf(pageapi.NotFound, "no such project"), nil, value{}, pageapi.NotFound, "invalid argument: no such project"},
		{"arguments nobody can check now", pageapi.Errorf(pageapi.Unavailable, "still loading"), nil, value{}, pageapi.Unavailable, "unavailable: still loading"},
	} {
		refuse, fail, data = tc.refuse, tc.fail, tc.data
		got := e.m.ReadArtifactResource(t.Context(), "test.branch", branchArgs)
		if got.Data != nil || got.Err == nil || got.Err.Error() != tc.text || plugin.ReadErrorCode(got.Err) != tc.code {
			t.Errorf("%s: %q %v", tc.name, plugin.ReadErrorCode(got.Err), got.Err)
		}
	}
}

// A page gets at most MaxReadBytes of a read, and a watch holds at most 16 MiB. The command line
// has neither: it gets the whole value, and the fields it selects of it.
func TestCommandLineReadsWhole(t *testing.T) {
	long := value{N: 7, Text: strings.Repeat("a", 17<<20)}
	e := testOps(t, func(*bus.Bus) []plugin.Provider {
		return []plugin.Provider{plugin.Watched(onBranch, fake[onBranchArgs]{
			read: func(context.Context, onBranchArgs) (value, error) { return long, nil },
		})}
	})
	e.start()
	if got := e.m.ReadArtifactResource(t.Context(), "test.branch", branchArgs); plugin.ReadErrorCode(got.Err) != pageapi.TooLarge {
		t.Errorf("a page's read = %v", got.Err)
	}
	for _, tc := range []struct {
		name   string
		fields []string
		want   value
	}{
		{"all of it", nil, long},
		{"what it selects", []string{"n"}, value{N: 7}},
	} {
		got := e.m.ReadData(t.Context(), plugin.DataCall{Resource: "test.branch", Args: branchArgs, Select: tc.fields})
		var v value
		if got.Err != nil || json.Unmarshal(got.Data, &v) != nil || v != tc.want {
			t.Errorf("%s: %d bytes, %v", tc.name, len(got.Data), got.Err)
		}
	}
}

// A page gets the sentence, without the kinds of error that were put in front of it on the way.
func TestPageErrorText(t *testing.T) {
	signedOut := errors.New("gh is not authenticated")
	for _, tc := range []struct {
		err  error
		want string
	}{
		{fmt.Errorf("%w: expected a branch name", plugin.ErrInvalidArgument), "expected a branch name"},
		{fmt.Errorf("%w: %w", plugin.ErrFailedPrecondition, pageapi.Errorf(pageapi.Changed, "the head changed")), "the head changed"},
		{fmt.Errorf("%w: %w", plugin.ErrFailedPrecondition, &pageapi.Error{Code: pageapi.Unavailable, Err: connect.NewError(connect.CodeFailedPrecondition, signedOut)}), signedOut.Error()},
		{fmt.Errorf("%w: %w", plugin.ErrFailedPrecondition, fmt.Errorf("%w: --id is required", command.ErrInvalidArgs)), "--id is required"},
		{fmt.Errorf("%w: %w", plugin.ErrFailedPrecondition, context.DeadlineExceeded), "it took too long"},
		// What stands further in is part of the sentence, and so is the only thing said.
		{fmt.Errorf("%w: could not open tab: %w: no space", plugin.ErrFailedPrecondition, plugin.ErrNotFound), "could not open tab: not found: no space"},
		{errors.New("cannot reach github: dial tcp"), "cannot reach github: dial tcp"},
		{plugin.ErrFailedPrecondition, "failed precondition"},
	} {
		if got := plugin.PageErrorText(tc.err); got != tc.want {
			t.Errorf("%v: %q, want %q", tc.err, got, tc.want)
		}
	}
}

// The pages of a plugin have a budget of calls a second. One over it can be made again. What the
// window reads ahead for a page spends none of it: the window limits those.
func TestTooManyCalls(t *testing.T) {
	var calls atomic.Int32
	e := withBranches(t, numbered(&calls))
	now := time.Now()
	e.opts.Now = func() time.Time { return now }
	board, _, _, _ := e.frontendCalls()
	board = following(board, "test.branch", branchArgs)
	ahead := board
	ahead.Prefetch = true
	for range 100 {
		if _, err := e.m.CallFrontend(t.Context(), ahead); err != nil {
			t.Fatalf("read ahead: %v", err)
		}
	}
	var err error
	made := 0
	for range 100 {
		if _, err = e.m.CallFrontend(t.Context(), board); err != nil {
			break
		}
		made++
	}
	if made != 32 {
		t.Errorf("%d calls in the second after the reads ahead, want 32", made)
	}
	wantFailure(t, plugin.ResourceSnapshot{Err: err}, pageapi.Unavailable, "too many plugin page commands")
	_, err = e.pageWatch(t.Context(), board)
	wantFailure(t, plugin.ResourceSnapshot{Err: err}, pageapi.Unavailable, "too many plugin page commands")
}

// A read has 15 seconds, for one page and for those that watch.
func TestReadTimeLimit(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var canceled atomic.Int32
		e := withBranches(t, func(ctx context.Context, _ onBranchArgs) (value, error) {
			<-ctx.Done()
			canceled.Add(1)
			return value{}, ctx.Err()
		})
		e.start()
		begin := time.Now()
		got := e.m.ReadArtifactResource(t.Context(), "test.branch", branchArgs)
		if d := time.Since(begin); d != 15*time.Second {
			t.Errorf("a read took %s", d)
		}
		wantFailure(t, got, pageapi.Timeout, "context deadline exceeded")

		ch := e.follow(t.Context(), "test.branch", branchArgs)
		time.Sleep(15*time.Second - time.Millisecond)
		synctest.Wait()
		if len(ch) != 0 || canceled.Load() != 1 {
			t.Error("a watch gave up early")
		}
		time.Sleep(time.Millisecond)
		synctest.Wait()
		if len(ch) != 1 || canceled.Load() != 2 {
			t.Fatal("a watch's read had no limit")
		}
		wantFailure(t, <-ch, pageapi.Timeout, "context deadline exceeded")
	})
}

// A page has a watch for each of its rows, and GitHub is asked for one at a time. The last row waits
// for longer than a read may take, and gets its value all the same.
func TestReadTimeLimitWithoutTheLine(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		github := make(chan struct{}, 1)
		e := withBranches(t, func(ctx context.Context, _ onBranchArgs) (value, error) {
			turn := slowread.InLine(ctx)
			select {
			case github <- struct{}{}:
			case <-ctx.Done():
				return value{}, ctx.Err()
			}
			turn()
			defer func() { <-github }()
			nap(ctx, 1200*time.Millisecond)
			return value{N: 1}, ctx.Err()
		})
		e.start()
		var rows []<-chan plugin.ResourceSnapshot
		for i := range 35 {
			rows = append(rows, e.follow(t.Context(), "test.branch", fmt.Sprintf(`{"repo":"o/r","branch":"b%d"}`, i)))
		}
		time.Sleep(35*1200*time.Millisecond + time.Second)
		synctest.Wait()
		for i, row := range rows {
			wantValue(t, fmt.Sprintf("row %d", i), row, 1)
		}
	})
}

// A watch that is unavailable tries again by itself until it works or the last page leaves.
// Any other failure waits for a change.
func TestUnavailableIsTriedAgain(t *testing.T) {
	for _, tc := range []struct {
		name    string
		fail    error
		retried bool
	}{
		{"unavailable", pageapi.Errorf(pageapi.Unavailable, "offline"), true},
		{"failed", errors.New("odd"), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var calls atomic.Int32
				var fail atomic.Bool
				fail.Store(true)
				e := withBranches(t, func(context.Context, onBranchArgs) (value, error) {
					n := calls.Add(1)
					if fail.Load() {
						return value{}, tc.fail
					}
					return value{N: n}, nil
				})
				e.start()
				pass := func(d time.Duration, want int32) {
					t.Helper()
					time.Sleep(d)
					synctest.Wait()
					if calls.Load() != want {
						t.Fatalf("%d reads, want %d", calls.Load(), want)
					}
				}
				ctx, leave := context.WithCancel(t.Context())
				defer leave()
				ch := e.follow(ctx, "test.branch", branchArgs)
				pass(0, 1)
				wantFailure(t, <-ch, plugin.ReadErrorCode(tc.fail), tc.fail.Error())
				if !tc.retried {
					pass(time.Hour, 1)
					return
				}
				pass(time.Minute-time.Second, 1)
				pass(time.Second, 2)
				pass(time.Minute, 3)
				if len(ch) != 0 {
					t.Errorf("told the same again: %v", (<-ch).Err)
				}
				fail.Store(false)
				pass(time.Minute, 4)
				wantValue(t, "the page", ch, 4)
				pass(time.Hour, 4)

				leave()
				synctest.Wait()
				fail.Store(true)
				ctx, leave = context.WithCancel(t.Context())
				defer leave()
				e.follow(ctx, "test.branch", branchArgs)
				pass(0, 5)
				leave()
				pass(time.Hour, 5)
			})
		})
	}
}

// What cannot listen for changes says so to the pages, rather than show a value that would
// go stale, and tries again.
func TestChangeThatCannotStart(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var reads, starts atomic.Int32
		e := testOps(t, func(b *bus.Bus) []plugin.Provider {
			return []plugin.Provider{plugin.Watched(onBranch, fake[onBranchArgs]{
				read: numbered(&reads),
				changes: func(onBranchArgs) []plugin.Change {
					return []plugin.Change{plugin.On[touched](b, nil), plugin.From(func(context.Context, func()) error {
						if starts.Add(1) <= 2 {
							return errors.New("no such folder")
						}
						return nil
					})}
				},
			})}
		})
		e.start()
		ch := e.follow(t.Context(), "test.branch", branchArgs)
		synctest.Wait()
		wantFailure(t, <-ch, pageapi.Unavailable, "no such folder")
		if e.touch("topic") != 0 {
			t.Error("the other change still listens")
		}
		time.Sleep(time.Minute)
		synctest.Wait()
		if starts.Load() != 2 || reads.Load() != 0 || len(ch) != 0 {
			t.Fatalf("%d starts, %d reads, %d updates after a minute", starts.Load(), reads.Load(), len(ch))
		}
		time.Sleep(time.Minute)
		synctest.Wait()
		wantValue(t, "the page", ch, 1)
		if e.touch("topic") != 1 {
			t.Error("not one subscription")
		}
		synctest.Wait()
		wantValue(t, "the page", ch, 2)
		time.Sleep(time.Hour)
		if starts.Load() != 3 {
			t.Errorf("%d starts", starts.Load())
		}
	})
}

// A panic in a provider is that call's failure and a line in the log. The daemon, the other
// pages and the next call go on.
func TestProviderPanics(t *testing.T) {
	const text = "failed precondition: the operation failed unexpectedly"
	synctest.Test(t, func(t *testing.T) {
		var at atomic.Value
		at.Store("")
		boom := func(where string) {
			if at.Load() == where {
				panic("boom in " + where)
			}
		}
		var log syncBuffer
		var reads atomic.Int32
		e := testOps(t, func(b *bus.Bus) []plugin.Provider {
			return []plugin.Provider{plugin.Watched(onBranch, fake[onBranchArgs]{
				normalize: func(*onBranchArgs) error { boom("normalize"); return nil },
				read: func(ctx context.Context, a onBranchArgs) (value, error) {
					n := reads.Add(1)
					boom("read")
					return value{N: n}, nil
				},
				changes: func(onBranchArgs) []plugin.Change {
					boom("changes")
					return []plugin.Change{
						plugin.From(func(context.Context, func()) error { boom("start"); return nil }),
						plugin.On(b, func(touched) bool { boom("event"); return true }),
					}
				},
			})}
		})
		e.opts.Log = slog.New(slog.NewTextHandler(&log, nil))
		e.start()
		logged := func(where string) {
			t.Helper()
			if got := log.take(); strings.Count(got, "a page operation panicked") != 1 || !strings.Contains(got, "boom in "+where) ||
				!strings.Contains(got, "operation=test.branch") || !strings.Contains(got, "provider_test.go") {
				t.Errorf("%s: logged %q", where, got)
			}
		}
		for _, where := range []string{"normalize", "read"} {
			at.Store(where)
			wantFailure(t, e.m.ReadArtifactResource(t.Context(), "test.branch", branchArgs), pageapi.Failed, text)
			logged(where)
		}
		at.Store("normalize")
		_, err := e.fileWatch(t.Context(), "test.branch", branchArgs)
		wantFailure(t, plugin.ResourceSnapshot{Err: err}, pageapi.Failed, text)
		logged("normalize")

		for _, where := range []string{"changes", "start"} {
			at.Store(where)
			ctx, leave := context.WithCancel(t.Context())
			ch := e.follow(ctx, "test.branch", branchArgs)
			synctest.Wait()
			wantFailure(t, <-ch, pageapi.Failed, text)
			logged(where)
			at.Store("")
			time.Sleep(time.Minute)
			synctest.Wait()
			if got := <-ch; got.Err != nil {
				t.Errorf("%s: still failing: %v", where, got.Err)
			}
			leave()
			synctest.Wait()
		}

		next := reads.Load() + 1 // before the watch starts, whose read may be over at once
		ch := e.follow(t.Context(), "test.branch", branchArgs)
		synctest.Wait()
		wantValue(t, "the page", ch, next)
		at.Store("read")
		e.touch("topic")
		synctest.Wait()
		wantKept(t, <-ch, fmt.Sprintf(`{"n":%d}`, next), pageapi.Failed, text)
		logged("read")
		at.Store("event")
		e.touch("topic")
		synctest.Wait()
		wantValue(t, "the page after an event nobody could judge", ch, reads.Load())
		logged("event")
	})
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) take() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.b.String()
	s.b.Reset()
	return out
}

// changing is a watch of something that changes with what changes makes, and how often it is read
// since the last call. Nothing is known of its value.
func changing(t *testing.T, changes func(*bus.Bus) []plugin.Change) (e *env, reads func() int32) {
	t.Helper()
	var n atomic.Int32
	e = testOps(t, func(b *bus.Bus) []plugin.Provider {
		return []plugin.Provider{plugin.Watched(onBranch, fake[onBranchArgs]{
			read: numbered(&n), changes: func(onBranchArgs) []plugin.Change { return changes(b) },
		})}
	})
	e.start()
	return e, func() int32 { synctest.Wait(); return n.Swap(0) }
}

// A full queue loses events, and any of them may have mattered: that is one change.
func TestOnAfterAFullQueue(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		started, busy := make(chan struct{}), make(chan struct{})
		var once sync.Once
		var looks, asked atomic.Int32
		e, reads := changing(t, func(b *bus.Bus) []plugin.Change {
			return []plugin.Change{plugin.Tracked(func() { looks.Add(1) }, plugin.On(b, func(e touched) bool {
				asked.Add(1)
				once.Do(func() { close(started); <-busy })
				return e.branch == "topic"
			}))}
		})
		ctx, leave := context.WithCancel(t.Context())
		e.follow(ctx, "test.branch", branchArgs)
		want := func(n int32, when string) {
			t.Helper()
			if got := reads(); got != n {
				t.Fatalf("%s: %d reads, want %d", when, got, n)
			}
		}
		want(1, "at first")
		e.touch("other")
		<-started // the pool is busy with it, and nothing can be waited for until it is not
		for range bus.DefaultQueue {
			if e.touch("other") != 1 {
				t.Fatal("an event was not queued")
			}
		}
		if e.touch("topic") != 0 {
			t.Fatal("the event that matters was not dropped")
		}
		if looks.Load() != 1 {
			t.Fatalf("%d looks before anything was missed", looks.Load())
		}
		close(busy)
		want(1, "after the drop")
		if looks.Load() != 2 || asked.Load() != 1+bus.DefaultQueue {
			t.Errorf("%d looks and %d events, want a second look instead of asking about what was missed", looks.Load(), asked.Load())
		}
		e.touch("other")
		want(0, "after an event for another branch")
		e.touch("topic")
		want(1, "after its own event")
		leave()
		synctest.Wait()
		if e.touch("topic") != 0 {
			t.Fatal("still subscribed")
		}
	})
}

func TestEvery(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		e, reads := changing(t, func(*bus.Bus) []plugin.Change { return []plugin.Change{plugin.Every(time.Minute)} })
		ctx, leave := context.WithCancel(t.Context())
		e.follow(ctx, "test.branch", branchArgs)
		reads()
		time.Sleep(3*time.Minute + time.Second)
		leave()
		if got := reads(); got != 3 {
			t.Errorf("%d reads in three minutes", got)
		}
		time.Sleep(time.Hour)
		if got := reads(); got != 0 {
			t.Errorf("%d reads without a watch", got)
		}
	})
}

// Paced reads at once when nothing has changed for a while, and then once in each interval for
// all that changes in it, the last change too.
func TestPaced(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var change [2]func()
		source := func(i int) plugin.Change {
			return plugin.From(func(_ context.Context, changed func()) error { change[i] = changed; return nil })
		}
		e, reads := changing(t, func(*bus.Bus) []plugin.Change {
			return []plugin.Change{plugin.Paced(time.Second, source(0), source(1))}
		})
		ctx, leave := context.WithCancel(t.Context())
		e.follow(ctx, "test.branch", branchArgs)
		want := func(when string, n int32) {
			t.Helper()
			if got := reads(); got != n {
				t.Errorf("%s: %d reads, want %d", when, got, n)
			}
		}
		want("at first", 1)
		time.Sleep(time.Minute + 300*time.Millisecond)
		want("before anything changed", 0)
		change[0]()
		want("at the first change", 1)
		for range 5 {
			change[0]()
			change[1]()
		}
		want("within the interval", 0)
		time.Sleep(700*time.Millisecond - time.Nanosecond)
		want("just before its end", 0)
		time.Sleep(time.Nanosecond)
		want("at its end", 1)
		time.Sleep(time.Minute)
		want("later", 0)
		change[1]()
		want("after a while", 1)
		change[1]()
		leave()
		time.Sleep(time.Minute)
		want("after the watch ended", 0)
	})
}

// Looked reads only when a look finds something else than before the last read.
func TestLooked(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var there atomic.Value
		there.Store("a")
		e, reads := changing(t, func(b *bus.Bus) []plugin.Change {
			return []plugin.Change{
				plugin.Looked(func() string { return there.Load().(string) }, plugin.Every(time.Minute)),
				plugin.On(b, func(e touched) bool { return e.branch == "topic" }),
			}
		})
		e.follow(t.Context(), "test.branch", branchArgs)
		want := func(when string, n int32) {
			t.Helper()
			if got := reads(); got != n {
				t.Errorf("%s: %d reads, want %d", when, got, n)
			}
		}
		want("at first", 1)
		time.Sleep(time.Hour)
		want("while nothing is different", 0)
		there.Store("b")
		time.Sleep(time.Hour)
		want("after something else is there", 1)
		there.Store("c")
		e.touch("topic")
		want("at a change that needs no look", 1)
		time.Sleep(time.Hour)
		want("after a read that has found what is there", 0)
	})
}

// The store refuses to start with providers it could not serve.
func TestProvidersOfAStore(t *testing.T) {
	branch := plugin.Watched(onBranch, fake[onBranchArgs]{})
	for name, providers := range map[string][]plugin.Provider{
		"two for one read":                    {branch, branch},
		"one for a read that is not declared": {plugin.OneShot(once, fake[moodArgs]{})},
	} {
		e := testOps(t, func(*bus.Bus) []plugin.Provider { return []plugin.Provider{branch} })
		e.opts.Providers = providers
		if _, err := plugin.New(e.opts); err == nil {
			t.Errorf("a store with %s", name)
		}
	}
}
