package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// follower is a page's watches with what it was told last of each.
type follower struct {
	t *testing.T
	m *plugin.Manager
	*plugin.PageWatches
	session string
	has     map[uint64]string
}

func followPage(t *testing.T, m *plugin.Manager, w *plugin.PageWatches, session string, err error) *follower {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
	return &follower{t: t, m: m, PageWatches: w, session: session, has: map[uint64]string{}}
}

func (f *follower) change(end []uint64, start ...plugin.PageWatch) {
	f.t.Helper()
	if err := f.m.ChangePageWatches(f.session, start, end); err != nil {
		f.t.Fatal(err)
	}
}

// next is the next message, as the text of each watch that it has.
func (f *follower) next() map[uint64]string {
	f.t.Helper()
	for {
		select {
		case <-f.Changed():
		case <-time.After(3 * time.Second):
			f.t.Fatal("no message")
		}
		out := map[uint64]string{}
		values, _ := f.Take()
		for _, v := range values {
			text := string(v.Data)
			if v.Err != nil {
				text = string(plugin.ReadErrorCode(v.Err)) + ": " + plugin.PageErrorText(v.Err)
			}
			if v.Refused {
				text = "refused " + text
			}
			out[v.ID], f.has[v.ID] = text, text
		}
		if len(out) > 0 {
			return out
		}
	}
}

func (f *follower) want(who string, want map[uint64]string) {
	f.t.Helper()
	if got := f.next(); fmt.Sprint(got) != fmt.Sprint(want) {
		f.t.Fatalf("%s: got %v, want %v", who, got, want)
	}
}

func branch(id uint64, fields ...string) plugin.PageWatch {
	return plugin.PageWatch{ID: id, Resource: "test.branch", ArgsJSON: branchArgs, Select: fields}
}

// Whatever one value changes for a page is one message, and only for those whose fields it
// changes. The page of a plugin and a trusted file have the same.
func TestPageWatches(t *testing.T) { onBothPages(t, testPageWatches) }

func testPageWatches(t *testing.T, backend bool) {
	for _, kind := range []string{"plugin", "file"} {
		t.Run(kind, func(t *testing.T) {
			c := newClock(t)
			c.backend = backend
			board, _, _, _ := c.frontendCalls()
			open := func() (*plugin.PageWatches, error) { return c.m.WatchArtifactResources(t.Context(), "s") }
			if kind == "plugin" {
				open = func() (*plugin.PageWatches, error) { return c.m.WatchFrontendResources(t.Context(), board, "s") }
			}
			w, err := open()
			f := followPage(t, c.m, w, "s", err)
			if _, err := open(); !errors.Is(err, plugin.ErrInvalidArgument) {
				t.Fatalf("a second stream of the same name: %v", err)
			}
			f.change(nil, branch(1), branch(2, "n"), branch(3, "text"), branch(4, "text"))
			f.want("at first", map[uint64]string{1: `{"n":1,"text":"first"}`, 2: `{"n":1}`, 3: `{"text":"first"}`, 4: `{"text":"first"}`})
			c.poll("first", nil)
			f.want("another number", map[uint64]string{1: `{"n":2,"text":"first"}`, 2: `{"n":2}`})
			c.poll("second", errors.New("offline"))
			f.want("a failure", map[uint64]string{1: "failed: offline", 2: "failed: offline", 3: "failed: offline", 4: "failed: offline"})

			// One that starts later begins where the others are, without another read. A number
			// that is in use stays what it was.
			c.poll("second", nil)
			f.next()
			f.change([]uint64{3, 99}, branch(5, "text"), branch(1, "n"))
			f.want("a later one", map[uint64]string{5: `{"text":"second"}`})
			c.poll("third", nil)
			f.want("without the one that ended", map[uint64]string{1: `{"n":5,"text":"third"}`, 2: `{"n":5}`, 4: `{"text":"third"}`, 5: `{"text":"third"}`})
			if c.count() != 5 {
				t.Errorf("%d reads", c.count())
			}

			other := plugin.PageWatch{ID: 6, Resource: "test.other", ArgsJSON: "{}"}
			f.change(nil, other, branch(7, "nope"), branch(8, "n"))
			got := f.next()
			if got[7] != `refused invalid: test.branch has no field "nope" to select` || got[8] != `{"n":5}` || len(got) != 3 || got[6][:8] != "refused " {
				t.Fatalf("refused: %v", got)
			}
		})
	}
}

// While values come as fast as they can and watches start and end, no message leaves a page
// with two revisions of the same field.
func TestPageWatchesAgree(t *testing.T) {
	var calls atomic.Int32
	e := withBranches(t, func(context.Context, pageapi.PRBranchArgs) (value, error) {
		n := calls.Add(1)
		return value{N: n, Text: fmt.Sprint(n)}, nil
	})
	e.start()
	w, err := e.m.WatchArtifactResources(t.Context(), "s")
	f := followPage(t, e.m, w, "s", err)
	f.change(nil, branch(1), branch(2, "n"), branch(3, "text"))
	stop := make(chan struct{})
	for _, loop := range []func(i uint64){
		func(uint64) { e.touch("topic") },
		func(i uint64) {
			// Every other one is there for two rounds.
			_ = e.m.ChangePageWatches("s", []plugin.PageWatch{branch(i+10, "n"), branch(i+1_000_000, "text", "n")}, []uint64{i + 9, i + 1_000_000 - 2})
		},
	} {
		done := make(chan struct{})
		t.Cleanup(func() { <-done })
		go func() {
			defer close(done)
			for i := uint64(0); ; i++ {
				select {
				case <-stop:
					return
				default:
					loop(i)
				}
			}
		}()
	}
	defer close(stop)
	started := 0
	for calls.Load() < 500 || started < 100 {
		got := f.next()
		var want value
		if err := json.Unmarshal([]byte(f.has[1]), &want); err != nil {
			t.Fatal(err)
		}
		for id, text := range got {
			if id > 3 {
				started++
			}
			var v value
			if err := json.Unmarshal([]byte(text), &v); err != nil {
				t.Fatal(err)
			}
			if (v.N != 0 && v.N != want.N) || (v.Text != "" && v.Text != want.Text) {
				t.Fatalf("after %d reads, %d has %s beside %s", calls.Load(), id, text, f.has[1])
			}
		}
		if n, text := fmt.Sprintf(`{"n":%d}`, want.N), fmt.Sprintf(`{"text":"%d"}`, want.N); f.has[2] != n || f.has[3] != text {
			t.Fatalf("%s and %s beside %s", f.has[2], f.has[3], f.has[1])
		}
	}
}

func TestPageWatchesLimit(t *testing.T) {
	var calls atomic.Int32
	e := withBranches(t, numbered(&calls))
	e.start()
	w, err := e.m.WatchArtifactResources(t.Context(), "s")
	f := followPage(t, e.m, w, "s", err)
	all := make([]plugin.PageWatch, 1001)
	for i := range all {
		all[i] = branch(uint64(i + 1))
	}
	f.change(nil, all...)
	for len(f.has) < len(all) {
		f.next()
	}
	const refused = "refused too-many: this page already has 1000 watches, the most it may have; end some, or watch only what is in view"
	if f.has[1000] != `{"n":1}` || f.has[1001] != refused {
		t.Fatalf("%q, %q", f.has[1000], f.has[1001])
	}
	f.change([]uint64{1}, branch(1002))
	f.want("in the place of another", map[uint64]string{1002: `{"n":1}`})
}

// A page's watches end with its stream and with the page, and nothing is followed for it then.
func TestPageWatchesEnd(t *testing.T) { onBothPages(t, testPageWatchesEnd) }

func testPageWatchesEnd(t *testing.T, backend bool) {
	for who, end := range map[string]func(e *env, leave, closeTab func()) error{
		"its stream": func(_ *env, leave, _ func()) error { leave(); return nil },
		"its tab":    func(_ *env, _, closeTab func()) error { closeTab(); return nil },
		"its plugin": func(e *env, _, _ func()) error { _, err := e.m.Disable(context.Background(), "demo"); return err },
	} {
		t.Run(who, func(t *testing.T) {
			var calls atomic.Int32
			e := withBranches(t, numbered(&calls))
			e.backend = backend
			_, detail, tab, _ := e.frontendCalls()
			ctx, leave := context.WithCancel(t.Context())
			defer leave()
			w, err := e.m.WatchFrontendResources(ctx, detail, "s")
			f := followPage(t, e.m, w, "s", err)
			f.change(nil, branch(1), branch(2))
			f.want("at first", map[uint64]string{1: `{"n":1}`, 2: `{"n":1}`})
			if err := end(e, leave, tab.cancel); err != nil {
				t.Fatal(err)
			}
			select {
			case <-f.Over():
			case <-time.After(3 * time.Second):
				t.Fatal("the watches go on")
			}
			listeners := 1
			for range 3000 {
				if err = e.m.ChangePageWatches("s", nil, nil); err != nil {
					if listeners = e.touch("topic"); listeners == 0 {
						break
					}
				}
				time.Sleep(time.Millisecond)
			}
			if !errors.Is(err, plugin.ErrNotFound) {
				t.Fatalf("a change of watches that are over: %v", err)
			}
			if got, later := f.Take(); len(got) != 0 || len(later) != 0 || listeners != 0 {
				t.Fatalf("left behind: %v and %d listeners", got, listeners)
			}
		})
	}
}
