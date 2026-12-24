package thread

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestCheckPage(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	home := filepath.Join(root, "home")
	cwd := filepath.Join(home, "proj")
	outside := filepath.Join(root, "elsewhere")
	for _, d := range []string{filepath.Join(cwd, "docs", "dir.html"), outside} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write := func(p string) string {
		if err := os.WriteFile(p, []byte("<h1>hi</h1>"), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	inCwd := write(filepath.Join(cwd, "docs", "page.html"))
	inHome := write(filepath.Join(home, "loose.html"))
	far := write(filepath.Join(outside, "far.html"))
	link := filepath.Join(home, "link.html")
	if err := os.Symlink(far, link); err != nil {
		t.Fatal(err)
	}
	// The artifacts folder outside home, as with a CODE_FOUNDRY_HOME beside the user's, and the
	// link with its old name that the update to 1.0.0 left.
	pages := filepath.Join(root, "cf-home", "artifacts")
	if err := os.MkdirAll(filepath.Join(pages, "t-1"), 0o755); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(root, "cf-home", "pages")
	if err := os.Symlink("artifacts", old); err != nil {
		t.Fatal(err)
	}
	own := write(filepath.Join(pages, "t-1", "own.html"))
	tests := []struct {
		name    string
		path    string
		wantErr error
		wantMsg string
	}{
		{"under home", inHome, nil, ""},
		{"in a checkout", inCwd, nil, ""},
		{"a thread's folder of artifacts, outside home", own, nil, ""},
		{"by the folder's old name", filepath.Join(old, "t-1", "own.html"), nil, ""},
		{"a relative path", "docs/page.html", ErrInvalidArgument, "is not an absolute path"},
		{"outside home", far, ErrInvalidArgument, "folder of artifacts ($CODE_FOUNDRY_PAGES)"},
		{"a symlink out of home", link, ErrInvalidArgument, "links outside your home directory"},
		{"a directory", filepath.Join(cwd, "docs", "dir.html"), ErrInvalidArgument, "is a directory, not a file"},
		{"missing", filepath.Join(cwd, "gone.html"), ErrNotFound, "no file at "},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := checkPage(home, []string{pages, old}, tt.path)
			if !errors.Is(err, tt.wantErr) || err != nil && !strings.Contains(err.Error(), tt.wantMsg) {
				t.Errorf("err = %v, want %v that says %q", err, tt.wantErr, tt.wantMsg)
			}
		})
	}
}

// A card has a path inside the thread's checkout relative to it, and any other whole: also one
// under home of a thread that runs there.
func TestCardPath(t *testing.T) {
	t.Parallel()
	for _, tt := range [][3]string{
		{"/h/proj", "/h/proj/docs/../docs/page.html", "docs/page.html"},
		{"/h/proj", "/h/loose.html", "/h/loose.html"},
		{"/h/proj", "/h/project/p.html", "/h/project/p.html"},
		{"/h", "/h/loose.html", "/h/loose.html"},
		{"", "/h/loose.html", "/h/loose.html"},
	} {
		if got := cardPath("/h", tt[0], tt[1]); got != tt[2] {
			t.Errorf("%s in %q = %q, want %q", tt[1], tt[0], got, tt[2])
		}
	}
}

func TestVisualSnapshots(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := e.connected(CreateOptions{NoProject: true})
	for _, markup := range []string{" ", strings.Repeat("x", 256<<10+1)} {
		if _, err := e.m.ShowVisual(e.ctx(), s.ID, markup, ""); !errors.Is(err, ErrInvalidArgument) {
			t.Fatalf("%d bytes: %v", len(markup), err)
		}
	}
	revisions := []string{"<p>A</p>", "<p>A</p>", "<p>B</p>"}
	var ids []string
	for i, html := range revisions {
		if i == 2 {
			e.restart()
		}
		it, err := e.m.ShowVisual(e.ctx(), s.ID, html, " Chart ")
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, it.ID)
	}
	e.restart()
	snap, err := e.m.Items(e.ctx(), s.ID)
	if err != nil {
		t.Fatal(err)
	}
	var got []Item
	for _, it := range snap.Items {
		if it.Kind == KindHTML {
			got = append(got, it)
		}
	}
	if len(got) != 3 || ids[0] == ids[1] {
		t.Fatalf("lost revision: %+v", got)
	}
	for i, it := range got {
		if it.ID != ids[i] || !reflect.DeepEqual(*it.HTML, HTMLPage{Title: "Chart", Markup: revisions[i]}) {
			t.Errorf("revision %d: %+v", i, it)
		}
	}
}
