package command_test

import (
	"context"
	"errors"
	"maps"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	core "github.com/alexwaumann/code-foundry/internal/layout"
)

// htmlTabs is threadPane with the HTML file open in both spaces: behind the thread's tab in its
// pane (t-f, self's), and in the second space (t-g, of no thread), as a view of it may be.
func htmlTabs(mine map[string]string) *core.State {
	st := threadPane()
	_, p := st.FindPane("p-main")
	p.Tabs = append(p.Tabs, &core.Tab{ID: "t-f", Kind: "file", Thread: self, Key: "file:/wt/p.html", Params: maps.Clone(mine)})
	_, two := st.FindPane("p-two")
	two.Tabs = append(two.Tabs, &core.Tab{ID: "t-g", Kind: "file", Key: "file:/wt/p.html", Params: map[string]string{"path": "/wt/p.html"}})
	return st
}

// file.open --look changes the look of the tab that is open, where it is, and nothing else of it:
// rendered ends its being open to edit, unless a thread asked for the edit. A view changes its
// own tab, in whatever space. With none open, the file opens with that look.
func TestFileOpenLook(t *testing.T) {
	asked := map[string]string{"path": "/wt/p.html", "edit": "1", "asker": self, "askId": "a1", "note": "Fill in the key"}
	view := command.Context{Origin: command.OriginPlugin, ActiveThreadID: self, ViewFile: "/wt/p.html", ViewTab: "t-g"}
	tests := []struct {
		name   string
		ctx    command.Context
		look   string
		args   map[string]string
		mine   map[string]string // t-f's params, nil for no tab of the file in self's space
		tab    string            // the tab that changes
		want   map[string]string // its params after
		focus  string
		opened bool
	}{
		{name: "a thread's rendered ends the user's edit, and keeps the line", ctx: selfCLI, look: "rendered",
			mine: map[string]string{"path": "/wt/p.html", "edit": "1", "line": "3", "seq": "9"}, tab: "t-f",
			want: map[string]string{"path": "/wt/p.html", "line": "3", "seq": "9", "look": "rendered"}, focus: "sp-main/p-main/t-a"},
		{name: "rendered over a thread's request to edit keeps the request", ctx: selfCLI, look: "rendered", mine: asked, tab: "t-f",
			want: map[string]string{"path": "/wt/p.html", "edit": "1", "asker": self, "askId": "a1", "note": "Fill in the key", "look": "rendered"}, focus: "sp-main/p-main/t-a"},
		{name: "source keeps the edit", ctx: selfCLI, look: "source", mine: map[string]string{"path": "/wt/p.html", "edit": "1", "look": "rendered"}, tab: "t-f",
			want: map[string]string{"path": "/wt/p.html", "edit": "1", "look": "source"}, focus: "sp-main/p-main/t-a"},
		{name: "the user's call takes the focus there", ctx: selfApp, look: "source", mine: map[string]string{"path": "/wt/p.html"}, tab: "t-f",
			want: map[string]string{"path": "/wt/p.html", "look": "source"}, focus: "sp-main/p-main/t-f"},
		{name: "a view changes its own tab, in another space", ctx: view, look: "rendered", mine: map[string]string{"path": "/wt/p.html"}, tab: "t-g",
			want: map[string]string{"path": "/wt/p.html", "look": "rendered"}, focus: "sp-main/p-main/t-a"},
		{name: "a page in a tab of something else changes the file's tab in the thread's space",
			ctx: command.Context{Origin: command.OriginPlugin, ActiveThreadID: self, ViewTab: "t-prs"}, look: "rendered",
			mine: map[string]string{"path": "/wt/p.html"}, tab: "t-f", want: map[string]string{"path": "/wt/p.html", "look": "rendered"}, focus: "sp-main/p-main/t-a"},
		{name: "a line with the look goes there", ctx: selfCLI, look: "source", args: map[string]string{"line": "5"},
			mine: map[string]string{"path": "/wt/p.html", "edit": "1", "line": "3", "endLine": "4", "seq": "9"}, tab: "t-f",
			want: map[string]string{"path": "/wt/p.html", "edit": "1", "line": "5", "seq": "*", "look": "source"}, focus: "sp-main/p-main/t-a"},
		{name: "none open: it opens with the look", ctx: selfCLI, look: "source", opened: true,
			want: map[string]string{"path": "/wt/p.html", "project": "r1", "base": "/wt", "look": "source"}, focus: "sp-main/p-main/t-a"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newOpenFixture(t)
			st := htmlTabs(tt.mine)
			if tt.mine == nil {
				_, p := st.FindPane("p-main")
				p.Tabs = p.Tabs[:1]
			}
			f.store.Put(st)
			before := len(f.tabsOf("file"))
			args := map[string]string{"path": "/wt/p.html", "look": tt.look}
			maps.Copy(args, tt.args)
			res := f.run(t, tt.ctx, "file.open", args)
			out := must(panelOf(res))
			if tt.opened {
				if n := len(f.tabsOf("file")); n != before+1 || out.Existing {
					t.Fatalf("%d file tabs (existing %v), want one more", n, out.Existing)
				}
				tt.tab = out.Tab
			} else if n := len(f.tabsOf("file")); n != before || !out.Existing {
				t.Fatalf("%d file tabs (existing %v), want the %d there were", n, out.Existing, before)
			}
			sp, p, tb := f.state().FindTab(tt.tab)
			if tb != nil && tt.want["seq"] == "*" && tb.Params["seq"] != "" && tb.Params["seq"] != tt.mine["seq"] {
				tt.want["seq"] = tb.Params["seq"] // another opening at the line
			}
			if tb == nil || !maps.Equal(tb.Params, tt.want) {
				t.Fatalf("%s = %+v, want params %v", tt.tab, tb, tt.want)
			}
			if !tt.opened {
				if was, _, _ := htmlTabs(tt.mine).FindTab(tt.tab); sp.ID != was.ID || p.TabIndex(tt.tab) < 0 {
					t.Errorf("%s moved to %s/%s", tt.tab, sp.ID, p.ID)
				}
			}
			if got := f.focus(); got != tt.focus {
				t.Errorf("focus = %s, want %s", got, tt.focus)
			}
		})
	}
}

// A thread hears where the tab is, and what it shows now.
func TestFileOpenLookMessage(t *testing.T) {
	f := newOpenFixture(t)
	f.store.Put(htmlTabs(map[string]string{"path": "/wt/p.html"}))
	res := f.run(t, selfCLI, "file.open", map[string]string{"path": "/wt/p.html", "look": "source"})
	want := "thread " + self + "'s tab t-f is already open in pane p-main (nothing new opened); windows=1; it shows the file's source, in the viewer chosen for files"
	if res.Message != want {
		t.Errorf("message = %q, want %q", res.Message, want)
	}
}

// --look is for an HTML file alone, and not with --edit or --images. A refusal changes nothing.
func TestFileOpenLookRefused(t *testing.T) {
	tests := []struct {
		name string
		args map[string]string
		arg  string
		says string
	}{
		{name: "not HTML", args: map[string]string{"path": "/wt/a.go", "look": "rendered"}, arg: "look", says: "not an .html or .htm file"},
		{name: "with --edit", args: map[string]string{"path": "/wt/p.html", "look": "source", "edit": "true"}, arg: "look", says: "not with --edit"},
		{name: "with --images", args: map[string]string{"images": `[{"path":"/wt/shot.png"}]`, "look": "rendered"}, arg: "look", says: "a file or --images"},
		{name: "another look", args: map[string]string{"path": "/wt/p.html", "look": "preview"}, arg: "look", says: "want one of rendered, source"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newOpenFixture(t)
			f.store.Put(htmlTabs(map[string]string{"path": "/wt/p.html", "edit": "1"}))
			ops := len(f.store.Ops())
			_, err := f.reg.Invoke(context.Background(), selfCLI, "file.open", tt.args)
			var bad *command.ArgError
			if !errors.As(err, &bad) || bad.Arg != tt.arg || !strings.Contains(bad.Msg, tt.says) {
				t.Fatalf("err = %#v, want --%s refused: %s", err, tt.arg, tt.says)
			}
			if n := len(f.store.Ops()); n != ops {
				t.Errorf("ops = %v, want none", f.store.Ops()[ops:])
			}
		})
	}
}
