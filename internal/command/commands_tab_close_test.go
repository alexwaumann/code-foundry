package command_test

import (
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	core "github.com/alexwaumann/code-foundry/internal/layout"
)

// tabIDs is a pane's tabs by id, in strip order; nil when the pane is gone.
func tabIDs(st *core.State, pane string) []string {
	_, p := st.FindPane(pane)
	if p == nil {
		return nil
	}
	var out []string
	for _, tb := range p.Tabs {
		out = append(out, tb.ID)
	}
	return out
}

// tab.close --others keeps one tab of its pane and closes the rest: the focused tab by default,
// or the one named; a thread's tab among them closes the thread with its linked tabs
// remembered; a terminal among them asks first (unless it is put away with its thread); only
// the user's close is recorded.
func TestCloseOtherTabs(t *testing.T) {
	others := func(args map[string]string) map[string]string {
		out := map[string]string{"others": "true"}
		maps.Copy(out, args)
		return out
	}
	keyed := func(tb *core.Tab) *core.Tab {
		_, tb.Key, _ = core.Identify(tb)
		return tb
	}
	file := func(id, path string) *core.Tab {
		return keyed(&core.Tab{ID: id, Kind: "file", Params: map[string]string{"path": path}})
	}
	term := func(id, thread string) *core.Tab {
		return keyed(&core.Tab{ID: id, Kind: "terminal", Thread: thread, Params: map[string]string{"terminal": "term-" + id}})
	}
	tests := []struct {
		name    string
		extra   []*core.Tab // added to p-left after t-a and t-prs
		uctx    command.Context
		args    map[string]string
		ask     string // the confirmation asked, "" for none
		code    connect.Code
		refused bool     // refused as a thread's call with an implicit id
		left    []string // p-left after
		right   []string // p-right after
		msg     string
		history int // entries in the reopen history after
	}{
		{name: "the focused tab", uctx: fromCLI, left: []string{"t-a"}, right: []string{"t-diff"},
			msg: "closed 1 other tab in pane p-left", history: 1},
		{name: "a tab named: the thread's tab among the others closes with its linked tab remembered",
			uctx: fromApp, args: map[string]string{"tab": "t-prs"}, left: []string{"t-prs"},
			history: 1},
		{name: "the CLI's message names the linked tabs remembered", extra: []*core.Tab{file("t-f", "/f")},
			uctx: fromCLI, args: map[string]string{"tab": "t-f"}, left: []string{"t-f"},
			msg: "closed 2 other tabs in pane p-left; 1 linked tab remembered", history: 1},
		{name: "a pane with no other tab", uctx: fromCLI, args: map[string]string{"tab": "t-diff"},
			left: []string{"t-a", "t-prs"}, right: []string{"t-diff"}, msg: "pane p-right has no other tabs (nothing changed)"},
		{name: "a thread's call is not recorded", uctx: fromThread, args: map[string]string{"tab": "t-a"},
			left: []string{"t-a"}, right: []string{"t-diff"}},
		{name: "a thread's call names its tab", uctx: fromThread, refused: true},
		{name: "an unknown tab", uctx: fromCLI, args: map[string]string{"tab": "t-nope"}, code: connect.CodeNotFound},
		{name: "a terminal among the others asks first", extra: []*core.Tab{term("t-t1", ""), file("t-f", "/f")},
			uctx: fromApp, args: map[string]string{"tab": "t-a"}, ask: "Close 3 tabs?\nmake gui-e2e is still running in one of them and ends."},
		{name: "two terminals", extra: []*core.Tab{term("t-t1", ""), term("t-t2", "")},
			uctx: fromCLI, args: map[string]string{"tab": "t-prs"}, ask: "Close 3 tabs?\nmake gui-e2e and go test ./... are still running in them and end."},
		{name: "an idle shell just closes", extra: []*core.Tab{term("t-t3", "")},
			uctx: fromCLI, args: map[string]string{"tab": "t-prs"}, left: []string{"t-prs"}, history: 1},
		{name: "a terminal put away with its thread does not ask", extra: []*core.Tab{term("t-t1", "s-aaaa00000001")},
			uctx: fromCLI, args: map[string]string{"tab": "t-prs"}, left: []string{"t-prs"},
			msg: "closed 1 other tab in pane p-left; 2 linked tabs remembered", history: 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newLayoutFixture(t)
			st := seeded()
			_, p := st.FindPane("p-left")
			p.Tabs = append(p.Tabs, tt.extra...)
			f.store.Put(st)
			before := f.store.Snapshot().Rev
			res, err := f.run(t, tt.uctx, "tab.close", others(tt.args))
			if tt.code != 0 || tt.refused {
				if (tt.refused && !errors.Is(err, command.ErrInvalidArgs)) || (!tt.refused && connect.CodeOf(err) != tt.code) {
					t.Fatalf("err %v, want %v", err, tt.code)
				}
				if f.store.Snapshot().Rev != before {
					t.Error("a refused call changed the layout")
				}
				return
			}
			if tt.ask != "" {
				var ce *command.ConfirmError
				if !errors.As(err, &ce) || ce.Text() != tt.ask || ce.Label != "Close tabs" {
					t.Fatalf("err %v, want the question %q", err, tt.ask)
				}
				if f.store.Snapshot().Rev != before {
					t.Fatal("a call waiting on its confirmation changed the layout")
				}
				if _, err := f.run(t, tt.uctx, "tab.close", others(tt.args), command.Confirmed(true)); err != nil {
					t.Fatal(err)
				}
				if got := tabIDs(f.state(), "p-left"); !slices.Equal(got, []string{tt.args["tab"]}) {
					t.Errorf("p-left %v after the confirmed call", got)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			st = f.state()
			if got := tabIDs(st, "p-left"); !slices.Equal(got, tt.left) {
				t.Errorf("p-left %v, want %v", got, tt.left)
			}
			if got := tabIDs(st, "p-right"); !slices.Equal(got, tt.right) {
				t.Errorf("p-right %v, want %v", got, tt.right)
			}
			if tt.msg != "" && res.Message != tt.msg {
				t.Errorf("message %q, want %q", res.Message, tt.msg)
			}
			if got := len(st.Space("sp-main").Closed); got != tt.history {
				t.Errorf("%d history entries, want %d", got, tt.history)
			}
		})
	}
}

// Close others from the app keeps the focus in the pane on the tab kept; from inside a thread
// the user's focus does not move.
func TestCloseOtherTabsFocus(t *testing.T) {
	f := newLayoutFixture(t)
	f.must(t, fromApp, "tab.close", map[string]string{"others": "true", "tab": "t-prs"})
	if got := f.focus(); got != "sp-main/p-left/t-prs" {
		t.Errorf("app: focus %s", got)
	}

	f = newLayoutFixture(t)
	st := seeded()
	st.Space("sp-main").Focus = "p-right"
	f.store.Put(st)
	f.must(t, fromThread, "tab.close", map[string]string{"others": "true", "tab": "t-a"})
	if got := f.focus(); got != "sp-main/p-right/t-diff" || !slices.Equal(tabIDs(f.state(), "p-left"), []string{"t-a"}) {
		t.Errorf("thread: focus %s", got)
	}
}

// One tab.reopen brings back every tab --others closed, in its old place, though there
// are more of them than the reopen history keeps entries.
func TestCloseOtherTabsReopen(t *testing.T) {
	dir := t.TempDir()
	f := newLayoutFixture(t)
	f.thread.Current = &v1.Thread{Id: "s-aaaa00000001"}
	st := seeded()
	_, p := st.FindPane("p-left")
	for i := range core.MaxClosed + 5 {
		path := filepath.Join(dir, fmt.Sprintf("f%d.go", i))
		if err := os.WriteFile(path, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		p.Tabs = append(p.Tabs, &core.Tab{ID: fmt.Sprintf("t-f%d", i), Kind: "file", Params: map[string]string{"path": path}})
	}
	f.store.Put(st)
	want := tabIDs(f.state(), "p-left")
	f.must(t, fromCLI, "tab.close", map[string]string{"others": "true", "tab": "t-prs"})
	if got := tabIDs(f.state(), "p-left"); !slices.Equal(got, []string{"t-prs"}) {
		t.Fatalf("p-left %v after --others", got)
	}
	f.must(t, fromCLI, "tab.reopen", nil)
	got := tabIDs(f.state(), "p-left")
	// The thread's tab comes back as its thread opens, under a new id.
	if len(got) != len(want) || !slices.Equal(got[1:], want[1:]) {
		t.Errorf("p-left %v, want %v", got, want)
	}
	if paneOfTab(f.state(), "t-diff") != "p-right" {
		t.Error("the thread's linked diff did not come back")
	}
	if f.focus() != "sp-main/p-left/"+got[0] {
		t.Errorf("focus %s, want the old active tab, the thread's", f.focus())
	}
}

// Several tabs close one after the other, each with an entry of its own in the history. A linked
// tab that went with its thread is not closed again, and a terminal among them asks first.
func TestCloseSeveralTabs(t *testing.T) {
	f := newLayoutFixture(t)
	res := f.must(t, fromCLI, "tab.close", map[string]string{"tab": "t-a,t-diff,t-prs"})
	if want := "closed tab t-a; 1 linked tab of its thread remembered\nclosed tab t-prs"; res.Message != want {
		t.Errorf("message %q, want %q", res.Message, want)
	}
	if st := f.state(); len(st.Space("sp-main").Closed) != 2 || paneOfTab(st, "t-diff") != "" {
		t.Errorf("history %d, want 2", len(st.Space("sp-main").Closed))
	}

	f = newLayoutFixture(t)
	st := seeded()
	_, p := st.FindPane("p-left")
	p.Tabs = append(p.Tabs, &core.Tab{ID: "t-t1", Kind: "terminal", Key: "terminal:x", Params: map[string]string{"terminal": "x"}})
	f.store.Put(st)
	_, err := f.run(t, fromCLI, "tab.close", map[string]string{"tab": "t-prs,t-t1"})
	if ce, ok := errors.AsType[*command.ConfirmError](err); !ok || ce.Text() != "Close 2 tabs?\nmake gui-e2e is still running in one of them and ends." {
		t.Errorf("err %v, want the question", err)
	}
	// One terminal that is named closes at once, as before.
	f.must(t, fromCLI, "tab.close", map[string]string{"tab": "t-t1"})
}

func TestCloseRefusals(t *testing.T) {
	for _, tt := range []struct {
		name string
		args map[string]string
		code connect.Code // 0: invalid arguments
	}{
		{"one of them unknown: none closes", map[string]string{"tab": "t-prs,t-nope"}, connect.CodeNotFound},
		{"tabs and a thread", map[string]string{"tab": "t-prs", "thread": "s-aaaa00000001"}, 0},
		{"a thread and --others", map[string]string{"others": "true", "thread": "s-aaaa00000001"}, 0},
		{"--others of two", map[string]string{"others": "true", "tab": "t-prs,t-a"}, 0},
		{"no thread is active", map[string]string{"thread": "active"}, 0},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newLayoutFixture(t)
			before := f.store.Snapshot().Rev
			_, err := f.run(t, fromCLI, "tab.close", tt.args)
			if tt.code == 0 && !errors.Is(err, command.ErrInvalidArgs) || tt.code != 0 && connect.CodeOf(err) != tt.code {
				t.Errorf("err %v, want %v", err, tt.code)
			}
			if f.store.Snapshot().Rev != before {
				t.Error("a refused call changed the layout")
			}
		})
	}
	// In a thread, `active` is the thread itself, which it may close.
	f := newLayoutFixture(t)
	f.must(t, command.Context{Origin: command.OriginCLI, ActiveThreadID: "s-aaaa00000001"}, "tab.close", map[string]string{"thread": "active"})
	if paneOfTab(f.state(), "t-a") != "" {
		t.Error("the thread's tab is still open")
	}
}
