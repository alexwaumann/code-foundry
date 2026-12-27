package pageop_test

import (
	"context"
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/layout"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// openedTabs keeps the tabs that pages open.
type openedTabs struct {
	tabs []*layout.Tab
	at   []plugin.Placement
}

func (o *openedTabs) OpenTab(_ context.Context, tb *layout.Tab, at plugin.Placement) (layout.Result, uint64, error) {
	o.tabs, o.at = append(o.tabs, tb), append(o.at, at)
	return layout.Result{Tab: "t-1"}, 7, nil
}

// does calls an action or a navigation with args, and returns it with the code of its error.
func (p *filePages) does(name string, args any) (plugin.ActionResult, pageapi.ErrorCode, error) {
	p.t.Helper()
	raw, err := json.Marshal(args)
	if err != nil {
		p.t.Fatal(err)
	}
	res, err := goes(p.t, p.m, name, string(raw))
	if err != nil {
		return res, plugin.ReadErrorCode(err), err
	}
	return res, "", nil
}

// A home folder with a checkout, keys, and links to both.
func openPages(t *testing.T) (*filePages, *openedTabs) {
	t.Helper()
	p, tabs := newFilePages(t), &openedTabs{}
	p.write("repo/src/a.go", "package a\n")
	p.write("notes/b.md", "# B\n")
	p.write("notes/p.html", "<p>P</p>\n")
	p.write(".ssh/id", "key")
	if err := os.Symlink(p.at(".ssh/id"), p.at("notes/key")); err != nil {
		t.Fatal(err)
	}
	p.d.Checkout = func(path string) (string, string, string) {
		if strings.HasPrefix(path, p.at("repo")+"/") {
			return "p-1", p.at("repo"), strings.TrimPrefix(path, p.at("repo")+"/")
		}
		return "", "", ""
	}
	p.m = manager(t, p.d, func(o *plugin.Options) { o.Tabs = tabs })
	return p, tabs
}

func TestFileOpen(t *testing.T) {
	p, tabs := openPages(t)
	in := func(path, base string) pageapi.FileTarget { return pageapi.FileTarget{Path: path, Base: base} }
	repo, notes := p.at("repo"), p.at("notes")
	for _, tc := range []struct {
		name string
		args pageapi.FileOpenArgs
		// want are the params beside the path and, for a line, a seq.
		path string
		want map[string]string
	}{
		{"of a checkout", pageapi.FileOpenArgs{FileTarget: in("src/a.go", repo)}, "repo/src/a.go", map[string]string{"project": "p-1", "base": repo}},
		{"of no project, at a line", pageapi.FileOpenArgs{FileTarget: in(p.at("notes/b.md"), ""), Line: 3}, "notes/b.md",
			map[string]string{"project": "", "base": notes, "line": "3"}},
		{"a range, to edit", pageapi.FileOpenArgs{FileTarget: in("~/notes/../repo/src/a.go", ""), Line: 3, EndLine: 5, Edit: true}, "repo/src/a.go",
			map[string]string{"project": "p-1", "base": repo, "line": "3", "endLine": "5", "edit": "1"}},
		{"a range of one line", pageapi.FileOpenArgs{FileTarget: in("b.md", notes), Line: 3, EndLine: 3}, "notes/b.md",
			map[string]string{"project": "", "base": notes, "line": "3"}},
		{"that no page may read", pageapi.FileOpenArgs{FileTarget: in("~/.ssh/id", "")}, ".ssh/id", map[string]string{"project": "", "base": p.at(".ssh")}},
		{"that no page may read and is not there", pageapi.FileOpenArgs{FileTarget: in("~/.ssh/none", "")}, ".ssh/none", map[string]string{"project": "", "base": p.at(".ssh")}},
		{"that leads to one", pageapi.FileOpenArgs{FileTarget: in("key", notes)}, "notes/key", map[string]string{"project": "", "base": notes}},
		{"an HTML file in a look", pageapi.FileOpenArgs{FileTarget: in("p.html", notes), Look: "source"}, "notes/p.html",
			map[string]string{"project": "", "base": notes, "look": "source"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tabs.tabs = nil
			res, _, err := p.does("file.open", tc.args)
			if err != nil || string(res.Data) != `{"existing":false,"focused":true}` || res.Message != "" || res.Question != nil || len(tabs.tabs) != 1 {
				t.Fatalf("%+v %v, opened %v", res, err, tabs.tabs)
			}
			// The page gets the data; the window, the tab that took the focus and the layout's revision.
			if res.LayoutTab != "t-1" || res.LayoutRevision != 7 {
				t.Errorf("tab %q at %d; want t-1 at 7 for the window", res.LayoutTab, res.LayoutRevision)
			}
			tb := tabs.tabs[0]
			if seq := tb.Params["seq"]; (seq != "") != (tc.args.Line > 0) {
				t.Errorf("seq %q for line %d", seq, tc.args.Line)
			}
			delete(tb.Params, "seq")
			want := maps.Clone(tc.want)
			want["path"] = p.at(tc.path)
			if tb.Kind != "file" || tb.Title != filepath.Base(tc.path) || tb.Thread != "" || !maps.Equal(tb.Params, want) {
				t.Errorf("%+v, want %v", tb, want)
			}
		})
	}

	tabs.tabs = nil
	for _, tc := range []struct {
		name string
		args any
		code pageapi.ErrorCode
		want string
	}{
		{"nothing there", target(p.at("notes/none.md")), pageapi.NotFound, "there is nothing at " + p.at("notes/none.md")},
		{"nothing there to edit", map[string]any{"path": p.at("notes/none.md"), "edit": true}, pageapi.NotFound, "there is nothing at"},
		{"a folder", target(notes), pageapi.Invalid, notes + " is a folder"},
		{"outside the home folder", target("/etc/hosts"), pageapi.Invalid, "outside"},
		{"relative to nothing", target("b.md"), pageapi.Invalid, "needs a base"},
		{"line 0", map[string]any{"path": p.at("notes/b.md"), "line": 0}, pageapi.Invalid, "line"},
		{"a range without a start", map[string]any{"path": p.at("notes/b.md"), "endLine": 4}, pageapi.Invalid, "endLine"},
		{"a range that ends before it", map[string]any{"path": p.at("notes/b.md"), "line": 5, "endLine": 4}, pageapi.Invalid, "endLine"},
		{"a thread", map[string]any{"path": p.at("notes/b.md"), "thread": "s-1"}, pageapi.Invalid, "thread"},
		{"a look of what is not HTML", map[string]any{"path": p.at("notes/b.md"), "look": "rendered"}, pageapi.Invalid, "not an .html or .htm file"},
		{"a look to edit", map[string]any{"path": p.at("notes/p.html"), "look": "source", "edit": true}, pageapi.Invalid, "without edit"},
		{"another look", map[string]any{"path": p.at("notes/p.html"), "look": "preview"}, pageapi.Invalid, "look"},
	} {
		if _, code, err := p.does("file.open", tc.args); code != tc.code || err == nil || !strings.Contains(plugin.PageErrorText(err), tc.want) {
			t.Errorf("%s: %q %v, want %s %q", tc.name, code, err, tc.code, tc.want)
		}
	}
	if len(tabs.tabs) != 0 {
		t.Errorf("opened %v", tabs.tabs)
	}
}
