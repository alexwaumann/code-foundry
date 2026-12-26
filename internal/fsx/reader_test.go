package fsx_test

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/fsx/fsxtest"
)

// readerHome is a home folder with a file in a folder its Reader refuses, and a temp folder.
func readerHome(t *testing.T) (r fsx.Reader, at func(string) string) {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	at = func(p string) string { return filepath.Join(base, p) }
	for _, d := range []string{"home/src", "home/.ssh", "tmp/secret", "outside"} {
		if err := os.MkdirAll(at(d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for p, text := range map[string]string{
		"home/.ssh/id": "a key", "home/src/a.md": "# a", "home/src/Makefile": "all:", "home/src/clip.mp4": "x",
		"tmp/secret/x.txt": "a key", "tmp/x.txt": "mine", "outside/x.txt": "outside",
	} {
		if err := os.WriteFile(at(p), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for p, to := range map[string]string{
		"home/src/key": "home/.ssh/id", "home/src/keys": "home/.ssh", "home/src/link.md": "home/src/a.md",
		"home/src/nothing": "home/src/gone", "home/src/out": "outside/x.txt", "home/src/temp": "tmp/x.txt",
	} {
		if err := os.Symlink(at(to), at(p)); err != nil {
			t.Fatal(err)
		}
	}
	if err := syscall.Mkfifo(at("home/src/fifo"), 0o644); err != nil {
		t.Fatal(err)
	}
	refused := func(p string) bool {
		if real, err := filepath.EvalSymlinks(p); err == nil {
			p = real
		}
		return fsx.Within(at("home/.ssh"), p) || fsx.Within(at("tmp/secret"), p)
	}
	return fsx.Reader{Roots: fsx.ReadRoots{Home: at("home"), Temp: []string{at("tmp")}}, Refused: refused}, at
}

func TestReader(t *testing.T) {
	r, at := readerHome(t)
	tests := []struct {
		path                 string
		refused, invalid     bool
		missing, dir         bool
		real, mime, contents string
		outsideHome          bool
	}{
		{path: "home/src/a.md", real: "home/src/a.md", mime: "text/markdown", contents: "# a"},
		{path: "home/src/link.md", real: "home/src/a.md", mime: "text/markdown", contents: "# a"},
		{path: "home/src/Makefile", real: "home/src/Makefile", mime: "text/plain; charset=utf-8", contents: "all:"},
		{path: "home/src/clip.mp4", real: "home/src/clip.mp4", mime: "video/mp4", contents: "x"},
		{path: "home/src", dir: true, real: "home/src"},
		{path: "home/src/none", missing: true},
		{path: "home/src/none/below", missing: true},
		{path: "home/src/a.md/below", missing: true},
		{path: "home/src/nothing", missing: true},
		{path: "home/src/fifo", invalid: true},
		{path: "home/src/temp", real: "tmp/x.txt", mime: "text/plain; charset=utf-8", contents: "mine", outsideHome: true},
		{path: "tmp/x.txt", real: "tmp/x.txt", mime: "text/plain", contents: "mine", outsideHome: true},
		{path: "outside/x.txt", invalid: true},
		{path: "outside/none", invalid: true},
		{path: "home/src/out", invalid: true},
		{path: "home/.ssh", refused: true},
		{path: "home/.ssh/id", refused: true},
		{path: "home/.ssh/none", refused: true},
		{path: "home/src/key", refused: true},
		{path: "home/src/keys", refused: true},
		{path: "home/src/keys/id", refused: true},
		{path: "tmp/secret/x.txt", refused: true},
	}
	for _, tt := range tests {
		t.Run(tt.path, func(t *testing.T) {
			c, err := r.Stat(at(tt.path))
			f, opened, openErr := r.Open(at(tt.path))
			for _, err := range []error{err, openErr} {
				if errors.Is(err, fsx.ErrRefused) != tt.refused || errors.Is(err, fsx.ErrInvalidArgument) != (tt.refused || tt.invalid) || (err != nil) != (tt.refused || tt.invalid) {
					t.Fatalf("error %v", err)
				}
			}
			if err != nil {
				if f != nil {
					t.Error("a refused file is open")
				}
				return
			}
			if c.NotFound != tt.missing || c.IsDir != tt.dir || opened.NotFound != tt.missing || opened.IsDir != tt.dir || c.OutsideHome != tt.outsideHome {
				t.Errorf("stat %+v, open %+v", c, opened)
			}
			if (f == nil) != (tt.missing || tt.dir) {
				t.Errorf("open gave %v", f)
			}
			if tt.missing {
				return
			}
			if c.RealPath != at(tt.real) || c.Revision == "" || c.Revision != opened.Revision || c.MIMEType != tt.mime {
				t.Errorf("stat %+v, open %+v", c, opened)
			}
			if f != nil {
				defer func() { _ = f.Close() }()
				if b, err := io.ReadAll(f); err != nil || string(b) != tt.contents {
					t.Errorf("contents %q, %v", b, err)
				}
			}
		})
	}
}

func TestReaderResolve(t *testing.T) {
	r, at := readerHome(t)
	want := at("home/src/a.md")
	for _, tt := range []struct{ base, path, want string }{
		{"", at("home/src/a.md"), want},
		{"", "~/src/a.md", want},
		{"", "~/src//../src/./a.md", want},
		{at("home/src"), "a.md", want},
		{"~/src", "a.md", want},
		{"~", "src/a.md", want},
		{at("home/src"), "../src/a.md", want},
		{"not/absolute", "~/src/a.md", ""},
		{"/elsewhere", "~/src/a.md", want},
		{"", at("home/src/link.md"), at("home/src/link.md")},
		{at("home"), "~x", at("home/~x")},
		{"", "~x/a.md", ""},
		{"", "a.md", ""},
		{"src", "a.md", ""},
		{at("home"), "", ""},
		{"", "", ""},
		{"", "/a\x00b", ""},
	} {
		got, err := r.Resolve(tt.base, tt.path)
		if got != tt.want || (err != nil) != (tt.want == "") || err != nil && !errors.Is(err, fsx.ErrInvalidArgument) {
			t.Errorf("%q in %q is %q, %v; want %q", tt.path, tt.base, got, err, tt.want)
		}
	}
}

// Anything can swap what is in a temp folder between the Reader's look and its open. No swap
// gives it a refused file, or blocks it.
func TestReaderFlip(t *testing.T) {
	for _, tt := range []struct {
		name, flip, read string
		makes            func(at func(string) string) []fsxtest.Maker
	}{
		{"a file and a link to a refused one", "tmp/y.txt", "tmp/y.txt", func(at func(string) string) []fsxtest.Maker {
			return []fsxtest.Maker{fsxtest.File("mine"), fsxtest.Link(at("tmp/secret/x.txt"))}
		}},
		{"a folder and a link to a refused one", "tmp/d", "tmp/d/x.txt", func(at func(string) string) []fsxtest.Maker {
			return []fsxtest.Maker{fsxtest.Dir("x.txt", "mine"), fsxtest.Link(at("tmp/secret"))}
		}},
		{"a file and a FIFO", "home/src/y", "home/src/y", func(func(string) string) []fsxtest.Maker {
			return []fsxtest.Maker{fsxtest.File("mine"), fsxtest.FIFO()}
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r, at := readerHome(t)
			fsxtest.Flip(t, at(tt.flip), tt.makes(at)...)
			fsxtest.Hammer(t, func() {
				_, _ = r.Stat(at(tt.read))
				f, _, err := r.Open(at(tt.read))
				if err != nil || f == nil {
					return
				}
				defer func() { _ = f.Close() }()
				if b, _ := io.ReadAll(f); strings.Contains(string(b), "key") {
					t.Errorf("read %q", b)
				}
			})
		})
	}
}

// Every way to save a file makes another revision, and an open file knows that it is not the
// one at its path any more.
func TestUnchanged(t *testing.T) {
	r, at := readerHome(t)
	path := at("home/src/a.md")
	for name, change := range map[string]func() error{
		"written": func() error { return os.WriteFile(path, []byte("# b"), 0o644) },
		"appended": func() error {
			f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
			if err != nil {
				return err
			}
			defer func() { _ = f.Close() }()
			_, err = f.WriteString("more")
			return err
		},
		"replaced": func() error {
			if err := os.WriteFile(path+"~", []byte("# c"), 0o644); err != nil {
				return err
			}
			return os.Rename(path+"~", path)
		},
		"replaced by one of the same size and time": func() error {
			fi, err := os.Stat(path)
			if err != nil {
				return err
			}
			if err := os.WriteFile(path+"~", make([]byte, fi.Size()), 0o644); err != nil {
				return err
			}
			if err := os.Chtimes(path+"~", fi.ModTime(), fi.ModTime()); err != nil {
				return err
			}
			return os.Rename(path+"~", path)
		},
	} {
		f, c, err := r.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		if !c.Unchanged(f) {
			t.Errorf("%s: changed before", name)
		}
		if err := change(); err != nil {
			t.Fatal(err)
		}
		if c.Unchanged(f) {
			t.Errorf("%s: not noticed", name)
		}
		_ = f.Close()
	}
	f, c, err := r.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	if err := os.Remove(path); err != nil || c.Unchanged(f) {
		t.Errorf("removed: not noticed, %v", err)
	}
}

// A page tells a refused file from other invalid reads by these words
// (plugins/bundled/file-viewer/src/thumbs.ts, refused): a new wording changes both.
func TestRefusedWords(t *testing.T) {
	if !strings.Contains(fsx.ErrRefused.Error(), "may not be read") {
		t.Fatalf("ErrRefused = %q: the file viewer's refused() looks for \"may not be read\"", fsx.ErrRefused)
	}
}
