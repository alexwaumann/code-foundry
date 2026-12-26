package pageop_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/fsx/fsxtest"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// filePages is the file operations as a page calls them, over a home folder of its own.
type filePages struct {
	t    *testing.T
	m    *plugin.Manager
	home string
	d    pageop.Deps
}

func newFilePages(t *testing.T) *filePages {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	p := &filePages{t: t, home: home, d: deps()}
	p.d.Files = preview.PageFiles(home, paths.New(filepath.Join(home, ".code-foundry")), nil)
	p.d.Links = preview.NewPageLinks(p.d.Files, "http://127.0.0.1:1", slog.Default())
	editor := &fsx.Writer{Root: home}
	p.d.CheckEdit = func(_ context.Context, base, path string) (string, error) { return editor.Editable(base, path) }
	p.m = manager(t, p.d)
	return p
}

func (p *filePages) at(rel string) string { return filepath.Join(p.home, rel) }

func (p *filePages) write(rel, text string) {
	p.t.Helper()
	if err := os.MkdirAll(filepath.Dir(p.at(rel)), 0o755); err != nil {
		p.t.Fatal(err)
	}
	if err := os.WriteFile(p.at(rel), []byte(text), 0o644); err != nil {
		p.t.Fatal(err)
	}
}

func (p *filePages) stat(args pageapi.FileTarget) (pageapi.FileInfo, error) {
	return call[pageapi.FileInfo](p, "file.stat", args)
}

func (p *filePages) read(args pageapi.FileReadArgs) (pageapi.FilePart, error) {
	return call[pageapi.FilePart](p, "file.read", args)
}

func call[R any](p *filePages, op string, args any) (out R, err error) {
	return callIn[R](p, p.t.Context(), op, args)
}

func callIn[R any](p *filePages, ctx context.Context, op string, args any) (out R, err error) {
	raw, err := json.Marshal(args)
	if err != nil {
		return out, err
	}
	s := p.m.ReadArtifactResource(ctx, op, string(raw))
	if s.Err != nil {
		return out, s.Err
	}
	if len(s.Data) > plugin.MaxReadBytes {
		return out, errors.New("the result is over the limit")
	}
	return out, json.Unmarshal(s.Data, &out)
}

// body is the part's bytes, and checks that it has text or contents.
func body(t *testing.T, part pageapi.FilePart) []byte {
	t.Helper()
	if (part.Text == nil) == (part.Contents == nil) || part.Binary && part.Text != nil {
		t.Fatalf("binary %v with text %v and contents %v", part.Binary, part.Text != nil, part.Contents != nil)
	}
	if part.Text != nil {
		return []byte(*part.Text)
	}
	return part.Contents
}

func target(path string) pageapi.FileTarget { return pageapi.FileTarget{Path: path} }

func TestFileStat(t *testing.T) {
	p := newFilePages(t)
	for rel, text := range map[string]string{
		"src/a.md": "# a", "src/photo.PNG": "x", "src/doc.pdf": "%PDF", "src/clip.mov": "x", "src/tone.m4a": "x",
		"src/logo.svg": "<svg/>", "src/LICENSE": "free", "src/blob": "\x00\x01", ".ssh/id": "key",
	} {
		p.write(rel, text)
	}
	if err := os.Symlink(p.at(".ssh/id"), p.at("src/key")); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(p.at("src/fifo"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		path, mime string
		media      pageapi.MediaKind
		size       int
		editable   bool
		viewable   bool
	}{
		{"src/a.md", "text/markdown", "", 3, true, true},
		{"src/photo.PNG", "image/png", "image", 1, false, true},
		{"src/doc.pdf", "application/pdf", "pdf", 4, false, true},
		{"src/clip.mov", "video/quicktime", "video", 1, false, true},
		{"src/tone.m4a", "audio/mp4", "audio", 1, false, true},
		{"src/logo.svg", "image/svg+xml", "image", 6, false, true},
		{"src/LICENSE", "text/plain; charset=utf-8", "", 4, true, true},
		{"src/blob", "application/octet-stream", "", 2, false, false},
	} {
		got, err := p.stat(pageapi.FileTarget{Base: "~", Path: tt.path})
		if err != nil || !got.Exists || got.Dir || got.Path != p.at(tt.path) || got.RealPath != got.Path || got.Size != tt.size ||
			got.MIME != tt.mime || got.Media != tt.media || got.Etag == "" || got.ModifiedAt.IsZero() || got.OutsideHome || got.Editable != tt.editable || got.Viewable != tt.viewable {
			t.Errorf("%s: %+v, %v", tt.path, got, err)
		}
	}
	if got, err := p.stat(target("~/src")); err != nil || !got.Exists || !got.Dir || got.Size != 0 || got.MIME != "" || got.Etag == "" || got.Editable || got.Viewable {
		t.Errorf("a folder: %+v, %v", got, err)
	}
	// The permission bits, of where a symlink leads.
	for path, mode := range map[string]os.FileMode{"src/a.md": 0o640, "src": 0o750} {
		if err := os.Chmod(p.at(path), mode); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(p.at("src/a.md"), p.at("src/link.md")); err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]int{"~/src/a.md": 0o640, "~/src/link.md": 0o640, "~/src": 0o750} {
		if got, err := p.stat(target(path)); err != nil || got.Mode == nil || *got.Mode != want {
			t.Errorf("the mode of %s: %+v, %v", path, got, err)
		}
	}
	if got, err := p.stat(target("~/src/none")); err != nil || got != (pageapi.FileInfo{Path: p.at("src/none")}) {
		t.Errorf("nothing: %+v, %v", got, err)
	}
	for _, path := range []string{"", "src/a.md", "~/src/fifo", "~/.ssh", "~/src/key", "/etc/hosts", "/dev/null"} {
		if got, err := p.stat(target(path)); plugin.ReadErrorCode(err) != pageapi.Invalid {
			t.Errorf("%q: %+v, %v", path, got, err)
		}
	}
}

func TestFileRead(t *testing.T) {
	p := newFilePages(t)
	for rel, text := range map[string]string{
		"a.txt": "héllo", "empty.txt": "", "latin.txt": "caf\xe9 noir", "blob": "\x00\x01", "log.txt": "one\ntwo\n", ".aws/credentials": "key",
	} {
		p.write(rel, text)
	}
	if err := os.Symlink(p.at(".aws/credentials"), p.at("key")); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(p.at("fifo"), 0o644); err != nil {
		t.Fatal(err)
	}
	stat, err := p.stat(target("~/a.txt"))
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name         string
		args         pageapi.FileReadArgs
		want         string
		offset, next int
		binary, text bool
		code         pageapi.ErrorCode
	}{
		{name: "text", args: pageapi.FileReadArgs{FileTarget: target("~/a.txt")}, want: "héllo", text: true},
		{name: "a part", args: pageapi.FileReadArgs{FileTarget: target("~/a.txt"), Offset: 1, Length: 2, Etag: stat.Etag}, want: "é", offset: 1, next: 3, text: true},
		{name: "empty", args: pageapi.FileReadArgs{FileTarget: target("~/empty.txt")}, text: true},
		{name: "empty at the end", args: pageapi.FileReadArgs{FileTarget: target("~/blob"), Offset: 2}, offset: 2, binary: true},
		{name: "not UTF-8", args: pageapi.FileReadArgs{FileTarget: target("~/latin.txt")}, want: "caf\xe9 noir"},
		{name: "binary", args: pageapi.FileReadArgs{FileTarget: target("~/blob")}, want: "\x00\x01", binary: true},
		{name: "tail", args: pageapi.FileReadArgs{FileTarget: target("~/log.txt"), Length: 5, Tail: true}, want: "two\n", offset: 4, text: true},
		{name: "another revision", args: pageapi.FileReadArgs{FileTarget: target("~/log.txt"), Etag: stat.Etag}, code: pageapi.Changed},
		{name: "a revision of nothing", args: pageapi.FileReadArgs{FileTarget: target("~/none"), Etag: stat.Etag}, code: pageapi.NotFound},
		{name: "nothing", args: pageapi.FileReadArgs{FileTarget: target("~/none")}, code: pageapi.NotFound},
		{name: "a folder", args: pageapi.FileReadArgs{FileTarget: target("~")}, code: pageapi.Invalid},
		{name: "a FIFO", args: pageapi.FileReadArgs{FileTarget: target("~/fifo")}, code: pageapi.Invalid},
		{name: "a device", args: pageapi.FileReadArgs{FileTarget: target("/dev/zero")}, code: pageapi.Invalid},
		{name: "refused", args: pageapi.FileReadArgs{FileTarget: target("~/.aws/credentials")}, code: pageapi.Invalid},
		{name: "a link to a refused one", args: pageapi.FileReadArgs{FileTarget: target("~/key")}, code: pageapi.Invalid},
		{name: "outside home", args: pageapi.FileReadArgs{FileTarget: target("/etc/hosts")}, code: pageapi.Invalid},
		{name: "relative without a base", args: pageapi.FileReadArgs{FileTarget: target("a.txt")}, code: pageapi.Invalid},
		{name: "a negative offset", args: pageapi.FileReadArgs{FileTarget: target("~/a.txt"), Offset: -1}, code: pageapi.Invalid},
		{name: "a negative length", args: pageapi.FileReadArgs{FileTarget: target("~/a.txt"), Length: -1}, code: pageapi.Invalid},
		{name: "after and an offset", args: pageapi.FileReadArgs{FileTarget: target("~/a.txt"), Offset: 1, After: "0.0.e3b0c44298fc1c149afbf4c8996fb924"}, code: pageapi.Invalid},
		{name: "after and tail", args: pageapi.FileReadArgs{FileTarget: target("~/a.txt"), Tail: true, After: "0.0.e3b0c44298fc1c149afbf4c8996fb924"}, code: pageapi.Invalid},
		{name: "after no mark", args: pageapi.FileReadArgs{FileTarget: target("~/a.txt"), After: "0.0"}, code: pageapi.Invalid},
		{name: "after a mark that is too long", args: pageapi.FileReadArgs{FileTarget: target("~/a.txt"), After: "0.99999999999.e3b0c44298fc1c149afbf4c8996fb924"}, code: pageapi.Invalid},
		{name: "tail at an offset", args: pageapi.FileReadArgs{FileTarget: target("~/a.txt"), Offset: 1, Tail: true}, code: pageapi.Invalid},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := p.read(tt.args)
			if tt.code != "" {
				if plugin.ReadErrorCode(err) != tt.code {
					t.Errorf("error %v, code %s", err, plugin.ReadErrorCode(err))
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if b := body(t, got); string(b) != tt.want || got.Offset != tt.offset || got.Next != tt.next || got.Binary != tt.binary || (got.Text != nil) != tt.text || got.Etag == "" {
				t.Errorf("%+v with %q", got, b)
			}
		})
	}
}

// The parts of a large file are its bytes, and none is over the limit, also where each byte
// takes six in JSON.
func TestFileReadInParts(t *testing.T) {
	p := newFilePages(t)
	for name, text := range map[string]string{
		"control.txt": strings.Repeat("\x01\x02\x1b", 700_000),
		"text.txt":    strings.Repeat("a line of text — “quoted” €\n", 100_000),
		"mixed.txt":   strings.Repeat("ok\n", 700_000) + "\xff" + strings.Repeat("ok\n", 700_000),
		"blob.bin":    strings.Repeat("\x00\xff\x10", 1_000_000),
	} {
		p.write(name, text)
		args := pageapi.FileReadArgs{FileTarget: target(p.at(name))}
		var got bytes.Buffer
		parts := 0
		for {
			part, err := p.read(args)
			if err != nil {
				t.Fatalf("%s at %d: %v", name, args.Offset, err)
			}
			parts++
			got.Write(body(t, part))
			if part.Next == 0 {
				break
			}
			args.Offset, args.Etag = part.Next, part.Etag
		}
		if sha256.Sum256(got.Bytes()) != sha256.Sum256([]byte(text)) {
			t.Errorf("%s: %d bytes in %d parts are not the file's %d", name, got.Len(), parts, len(text))
		}
		if parts < 2 {
			t.Errorf("%s came in one part", name)
		}
	}
}

// A page that gives the mark of what it has gets what was added since, or hears that the file
// is another one now. Neither the size nor the inode tells the two apart.
func TestFileReadAfter(t *testing.T) {
	p := newFilePages(t)
	const had = "one\ntwo\n"
	for _, tt := range []struct {
		name, now string
		want      string
		changed   bool
	}{
		{name: "grown", now: had + "three\n", want: "three\n"},
		{name: "the same", now: had},
		{name: "another one of the same size", now: "one\n2wo\n", changed: true},
		{name: "edited, and grown", now: "0ne\ntwo\nthree\n", changed: true},
		{name: "cut", now: "one\n", changed: true},
		{name: "empty", now: "", changed: true},
	} {
		for how, save := range map[string]func(){
			"in place":     func() { p.write("log.txt", tt.now) },
			"renamed over": func() { p.write("next", tt.now); _ = os.Rename(p.at("next"), p.at("log.txt")) },
		} {
			t.Run(tt.name+" "+how, func(t *testing.T) {
				p.write("log.txt", had)
				first, err := p.read(pageapi.FileReadArgs{FileTarget: target("~/log.txt")})
				if err != nil {
					t.Fatal(err)
				}
				save()
				got, err := p.read(pageapi.FileReadArgs{FileTarget: target("~/log.txt"), After: first.Mark})
				if tt.changed {
					if plugin.ReadErrorCode(err) != pageapi.Changed {
						t.Errorf("%+v, %v", got, err)
					}
					return
				}
				if err != nil || string(body(t, got)) != tt.want || got.Offset != len(had) || got.Next != 0 || got.Size != len(tt.now) {
					t.Errorf("%+v, %v", got, err)
				}
			})
		}
	}
}

// The marks of parts that were read one after another stand for all of them, up to 1 MiB.
func TestFileReadAfterParts(t *testing.T) {
	p := newFilePages(t)
	const mib = 1 << 20
	text := strings.Repeat("0123456789abcde\n", 3*mib/16)
	p.write("log.txt", text)
	var mark string
	var got bytes.Buffer
	for _, length := range []int{mib, mib, mib / 2, 100, mib} {
		part, err := p.read(pageapi.FileReadArgs{FileTarget: target("~/log.txt"), After: mark, Length: length})
		if err != nil {
			t.Fatal(err)
		}
		mark = part.Mark
		got.Write(body(t, part))
	}
	if got.String() != text {
		t.Fatalf("%d bytes are not the file's %d", got.Len(), len(text))
	}
	for _, tt := range []struct {
		name string
		at   int
		code pageapi.ErrorCode
	}{
		{"in the last MiB", 2*mib + 1, pageapi.Changed},
		{"before it, which is not looked at", 2*mib - 1, ""},
	} {
		p.write("log.txt", text[:tt.at]+"!"+text[tt.at+1:]+"more")
		part, err := p.read(pageapi.FileReadArgs{FileTarget: target("~/log.txt"), After: mark})
		if tt.code != "" && plugin.ReadErrorCode(err) != tt.code || tt.code == "" && (err != nil || *part.Text != "more") {
			t.Errorf("a change %s: %v", tt.name, err)
		}
	}
}

// A file that is replaced while its parts are read: each read is of one version or says
// changed, and the parts of one revision are never of two versions.
func TestFileReplacedDuringRead(t *testing.T) {
	p := newFilePages(t)
	const size = 60_000
	a, b := []byte(strings.Repeat("a", size)), []byte(strings.Repeat("b", size))
	for name, save := range map[string]func(path string, text []byte) error{
		"written in place": func(path string, text []byte) error { return os.WriteFile(path, text, 0o644) },
		"renamed over": func(path string, text []byte) error {
			if err := os.WriteFile(path+"~", text, 0o644); err != nil {
				return err
			}
			return os.Rename(path+"~", path)
		},
	} {
		t.Run(name, func(t *testing.T) {
			path := p.at(strings.ReplaceAll(name, " ", "-"))
			p.write(filepath.Base(path), string(a))
			ctx, stop := context.WithCancel(t.Context())
			done := make(chan struct{})
			go func() {
				defer close(done)
				for i := 0; ctx.Err() == nil; i++ {
					if err := save(path, [][]byte{a, b}[i%2]); err != nil {
						t.Error(err)
					}
					time.Sleep(time.Duration(i%5) * 300 * time.Microsecond) // some reads fit between two saves
				}
			}()
			defer func() { stop(); <-done }()
			changed, whole := 0, 0
			fsxtest.Hammer(t, func() {
				info, err := p.stat(target(path))
				if err != nil || !info.Exists || info.Size != size {
					return
				}
				args := pageapi.FileReadArgs{FileTarget: target(path), Etag: info.Etag, Length: size / 2}
				var got []byte
				for {
					part, err := p.read(args)
					if code := plugin.ReadErrorCode(err); err != nil && code != pageapi.Changed && code != pageapi.NotFound {
						t.Errorf("%v", err)
					}
					if err != nil {
						changed++
						return
					}
					got = append(got, body(t, part)...)
					if args.Offset = part.Next; part.Next == 0 {
						break
					}
				}
				whole++
				if !bytes.Equal(got, a) && !bytes.Equal(got, b) {
					t.Errorf("%d bytes, %d of them a", len(got), bytes.Count(got, []byte("a")))
				}
			})
			t.Logf("%d whole, %d changed", whole, changed)
		})
	}
}

// A watched path: every way to save, remove and make it again reaches the page within a
// second, however the page spells it, and nothing else does.
func TestFileStatWatch(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := newFilePages(t)
		p.write("app/a.txt", "one")
		ctx, leave := context.WithCancel(t.Context())
		defer leave()
		watch := func(path string) <-chan plugin.ResourceSnapshot {
			ch, err := p.m.WatchData(ctx, plugin.DataCall{Resource: "file.stat", Args: fmt.Sprintf(`{"base":%q,"path":%q}`, p.at("app"), path)})
			if err != nil {
				t.Fatal(err)
			}
			return ch
		}
		other := "~/app/../app/a.txt"
		if _, err := os.Stat(p.at("APP/A.TXT")); err == nil {
			other = "~/APP/A.TXT" // the disk takes it for the same name
		}
		first, second := watch("a.txt"), watch(other)
		// next is what both pages hear next, which must be the same value.
		next := func(when string) pageapi.FileInfo {
			t.Helper()
			synctest.Wait()
			var got [2]string
			for i, ch := range []<-chan plugin.ResourceSnapshot{first, second} {
				select {
				case s := <-ch:
					if s.Err != nil {
						t.Fatalf("%s: %v", when, s.Err)
					}
					got[i] = string(s.Data)
				default:
					t.Fatalf("%s: nothing", when)
				}
			}
			var out pageapi.FileInfo
			if err := json.Unmarshal([]byte(got[0]), &out); err != nil || got[0] != got[1] {
				t.Fatalf("%s: %q and %q, %v", when, got[0], got[1], err)
			}
			return out
		}
		quiet := func(when string) {
			t.Helper()
			synctest.Wait()
			if len(first)+len(second) > 0 {
				t.Fatalf("%s: something", when)
			}
		}
		seen := map[string]bool{}
		fresh := func(when string, i pageapi.FileInfo, size int) {
			t.Helper()
			if !i.Exists || i.Size != size || seen[i.Etag] {
				t.Errorf("%s: %+v", when, i)
			}
			seen[i.Etag] = true
		}
		fresh("at first", next("at first"), 3)
		time.Sleep(time.Minute)
		quiet("without a change")

		p.write("app/a.txt", "two")
		time.Sleep(time.Second)
		fresh("written", next("written"), 3)
		p.write("app/a.txt", "by the app")
		bus.Publish(p.d.Bus, project.FileWritten{Path: p.at("app/a.txt")})
		time.Sleep(250 * time.Millisecond) // sooner than it is asked for
		fresh("written by the app", next("written by the app"), 10)
		p.write("app/a.txt~", "by rename")
		if err := os.Rename(p.at("app/a.txt~"), p.at("app/a.txt")); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Second)
		fresh("replaced", next("replaced"), 9)
		if err := os.Remove(p.at("app/a.txt")); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Second)
		if i := next("removed"); i.Exists || i.Etag != "" {
			t.Errorf("removed: %+v", i)
		}
		if err := os.Rename(p.at("app"), p.at("gone")); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Second)
		quiet("without its folder")
		p.write("app/a.txt", "again")
		time.Sleep(time.Second)
		fresh("made again", next("made again"), 5)
		// Who may read it is no new etag, but it is news.
		if err := os.Chmod(p.at("app/a.txt"), 0o600); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Second)
		if i := next("chmod"); !i.Exists || i.Mode == nil || *i.Mode != 0o600 || !seen[i.Etag] {
			t.Errorf("chmod: %+v", i)
		}

		// In a checkout the project store's event is faster than the second.
		files := func(root, path string, truncated bool) {
			e := project.WorktreeFilesChanged{Path: root, Truncated: truncated}
			if path != "" {
				e.Files = []project.ChangedFile{{Path: path, Op: project.FileModified}}
			}
			bus.Publish[project.Event](p.d.Bus, e)
		}
		for i, e := range []struct {
			root, path string
			truncated  bool
			ours       bool
		}{
			{p.at("app"), "a.txt", false, true},
			{p.home, "app/a.txt", false, true},
			{p.home, "app/", false, true},
			{p.home, "", true, true},
			{p.home, "app/a.txt.bak", false, false},
			{p.home, "ap", false, false},
			{p.at("elsewhere"), "a.txt", true, false},
		} {
			when := fmt.Sprintf("after event %d", i)
			p.write("app/a.txt", strings.Repeat("x", 10+i))
			files(e.root, e.path, e.truncated)
			if !e.ours {
				quiet(when)
				time.Sleep(time.Second)
			}
			fresh(when, next(when), 10+i)
			time.Sleep(2 * time.Second)
			quiet(when + ", later")
		}

		leave()
		synctest.Wait()
		for _, ch := range []<-chan plugin.ResourceSnapshot{first, second} {
			if _, open := <-ch; open {
				t.Error("a watch goes on without its page")
			}
		}
	})
}

// A page's read of file.stat has an address of the file, for that page and until it closes: a
// read of no open page has none, and neither has what is no file.
func TestFileStatURL(t *testing.T) {
	p := newFilePages(t)
	p.write("shot one.png", "pixels")
	p.write("notes", "text")
	p.write(".ssh/id", "key")
	if err := os.Symlink(p.at(".ssh/id"), p.at("key.png")); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(p.at("fifo"), 0o644); err != nil {
		t.Fatal(err)
	}
	closed, closePage := context.WithCancel(t.Context())
	closePage()
	open := plugin.WithOpenPage(t.Context(), t.Context())
	for _, tt := range []struct {
		name string
		ctx  context.Context
		args pageapi.FileTarget
		url  bool
		code pageapi.ErrorCode
	}{
		{"by its name", open, pageapi.FileTarget{Base: "~", Path: "shot one.png"}, true, ""},
		{"by its bytes", open, target("~/notes"), true, ""},
		{"no page", t.Context(), target("~/notes"), false, ""},
		{"a page that closed", plugin.WithOpenPage(t.Context(), closed), target("~/notes"), false, ""},
		{"nothing there", open, target("~/none.png"), false, ""},
		{"a folder", open, target("~/.ssh/.."), false, ""},
		{"a pipe", open, target("~/fifo"), false, pageapi.Invalid},
		{"a key", open, target("~/.ssh/id"), false, pageapi.Invalid},
		{"a link to a key", open, target("~/key.png"), false, pageapi.Invalid},
		{"outside home", open, target("/etc/hosts"), false, pageapi.Invalid},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := callIn[pageapi.FileInfo](p, tt.ctx, "file.stat", tt.args)
			if tt.code != "" {
				if err == nil || plugin.ReadErrorCode(err) != tt.code {
					t.Fatalf("%+v, %v, want %s", got, err, tt.code)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !tt.url {
				if got.URL != "" {
					t.Errorf("an address: %+v", got)
				}
				return
			}
			if !strings.HasPrefix(got.URL, "http://127.0.0.1:1/page-files/") || !strings.HasSuffix(got.URL, "?revision="+got.Etag) {
				t.Errorf("%+v", got)
			}
			// What a page reads is its own: a read of no page that comes after has no address.
			if again, err := callIn[pageapi.FileInfo](p, t.Context(), "file.stat", tt.args); err != nil || again.URL != "" || again.Etag != got.Etag {
				t.Errorf("then %+v, %v", again, err)
			}
		})
	}
}

// A page learns at once that a file gained or lost unsaved text, and nothing of the text: a
// hand-in as the user types tells it nothing new. A file that is not there yet can have some.
func TestFileStatSaysUnsaved(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := newFilePages(t)
		p.write("app/a.txt", "on disk")
		ctx, leave := context.WithCancel(t.Context())
		defer leave()
		ch, err := p.m.WatchData(ctx, plugin.DataCall{Resource: "file.stat", Args: fmt.Sprintf(`{"path":%q}`, p.at("app/a.txt"))})
		if err != nil {
			t.Fatal(err)
		}
		next := func(when string) pageapi.FileInfo {
			t.Helper()
			synctest.Wait()
			select {
			case s := <-ch:
				if s.Err != nil {
					t.Fatalf("%s: %v", when, s.Err)
				}
				if strings.Contains(string(s.Data), "secret") {
					t.Fatalf("%s: the page heard the text: %s", when, s.Data)
				}
				var out pageapi.FileInfo
				if err := json.Unmarshal(s.Data, &out); err != nil {
					t.Fatal(err)
				}
				return out
			default:
				t.Fatalf("%s: nothing", when)
			}
			return pageapi.FileInfo{}
		}
		if next("at first").Unsaved {
			t.Fatal("unsaved before anything was typed")
		}
		a := p.at("app/a.txt")
		typed, err := p.d.Unsaved.Edit(a, a, "secret", "e")
		if err != nil {
			t.Fatal(err)
		}
		if got := next("typed"); !got.Unsaved || got.Size != len("on disk") {
			t.Fatalf("typed: %+v", got)
		}
		if _, err := p.d.Unsaved.Edit(a, a, "secret, longer", typed.Etag); err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		if len(ch) > 0 {
			t.Fatal("a hand-in told the page something")
		}
		if _, err := p.d.Unsaved.Discard(a, ""); err != nil {
			t.Fatal(err)
		}
		if next("dropped").Unsaved {
			t.Fatal("unsaved after the text was dropped")
		}
		made := p.at("app/new.txt")
		if _, err := p.d.Unsaved.Edit(made, made, "secret", ""); err != nil {
			t.Fatal(err)
		}
		if info, err := p.stat(target(made)); err != nil || info.Exists || !info.Unsaved {
			t.Fatalf("a new file's text: %+v, %v", info, err)
		}
	})
}
