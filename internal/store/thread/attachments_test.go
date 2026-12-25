package thread

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

var (
	pngData  = append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 32)...)
	jpegData = append([]byte("\xff\xd8\xff\xe0"), make([]byte, 32)...)
	gifData  = append([]byte("GIF89a"), make([]byte, 32)...)
	webpData = append([]byte("RIFF\x00\x00\x00\x00WEBPVP8 "), make([]byte, 32)...)
	pdfData  = append([]byte("%PDF-1.4\n"), make([]byte, 32)...)
)

func TestAttachmentType(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name    string
		mime    string
		data    []byte
		wantExt string
	}{
		{"png", "image/png", pngData, ".png"},
		{"jpeg", "image/jpeg", jpegData, ".jpg"},
		{"gif", "image/gif", gifData, ".gif"},
		{"webp", "image/webp", webpData, ".webp"},
		{"pdf", "application/pdf", pdfData, ".pdf"},
		{"pdf over the image limit", "application/pdf", append(bytes.Clone(pdfData), make([]byte, MaxAttachmentBytes)...), ".pdf"},
		{"pdf too large", "application/pdf", append(bytes.Clone(pdfData), make([]byte, MaxPDFAttachmentBytes)...), ""},
		{"pdf declared, image content", "application/pdf", pngData, ".png"},
		{"image declared, large pdf content", "image/png", append(bytes.Clone(pdfData), make([]byte, MaxAttachmentBytes)...), ".pdf"},
		{"pdf declared, text content", "application/pdf", []byte("hello, not a pdf"), ""},
		{"mime parameters and case", "Image/PNG; charset=binary", pngData, ".png"},
		{"extension follows content", "image/png", jpegData, ".jpg"},
		{"svg refused", "image/svg+xml", []byte("<svg/>"), ""},
		{"text refused", "text/plain", []byte("hello"), ""},
		{"bad mime", "image/", pngData, ""},
		{"empty mime", "", pngData, ""},
		{"empty data", "image/png", nil, ""},
		{"content not an image", "image/png", []byte("#!/bin/sh\necho hi\n"), ""},
		{"too large", "image/png", append(bytes.Clone(pngData), make([]byte, MaxAttachmentBytes)...), ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ext, err := attachmentType(tt.mime, tt.data)
			if tt.wantExt == "" {
				if !errors.Is(err, ErrInvalidArgument) {
					t.Fatalf("err = %v, want invalid argument", err)
				}
				return
			}
			if err != nil || ext != tt.wantExt {
				t.Fatalf("attachmentType = %q, %v; want %q", ext, err, tt.wantExt)
			}
		})
	}
}

func TestStageAttachment(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "attachments")
	e := newEnv(t, func(o *Options) { o.AttachmentsDir = dir })
	p, err := e.m.StageAttachment(e.ctx(), "../../etc/passwd.png", "image/png", pngData, 0)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(p) != dir || !regexp.MustCompile(`^[0-9a-f]{32}\.png$`).MatchString(filepath.Base(p)) {
		t.Fatalf("path = %q", p)
	}
	fi, err := os.Stat(p)
	if err != nil || fi.Mode().Perm() != 0o600 || fi.Size() != int64(len(pngData)) {
		t.Fatalf("staged file = %v, %v", fi, err)
	}
	if di, err := os.Stat(dir); err != nil || di.Mode().Perm() != 0o700 {
		t.Fatalf("dir = %v, %v", di, err)
	}
	p2, err := e.m.StageAttachment(e.ctx(), "a.png", "image/png", pngData, 0)
	if err != nil || p2 == p {
		t.Fatalf("second stage = %q, %v", p2, err)
	}
	if _, err := e.m.StageAttachment(e.ctx(), "a.txt", "text/plain", []byte("x"), 0); !errors.Is(err, ErrInvalidArgument) {
		t.Errorf("text staged: %v", err)
	}
	// An image ignores a page hint.
	if p3, err := e.m.StageAttachment(e.ctx(), "b.png", "image/png", pngData, 4); err != nil || !regexp.MustCompile(`^[0-9a-f]{32}\.png$`).MatchString(filepath.Base(p3)) {
		t.Errorf("image with a hint = %q, %v", p3, err)
	}

	// Create appends the staged paths to the first message's text.
	s := e.create(CreateOptions{InitialPrompt: "look", Attachments: []string{p, dir + "/./" + filepath.Base(p2)}})
	want := "look\n\nAttached image: " + p + "\nAttached image: " + p2
	e.waitSent("the prompt", func(m map[string]any) bool { return userTextOf(m) == want })
	// Claude may read the staged files without a permission prompt, in every spawn.
	if argv := e.spec(s.ID).Argv; argOf(argv, "--add-dir") != dir {
		t.Errorf("argv = %q, want --add-dir %s", argv, dir)
	}
	e.exit(s.ID, 0)
	e.waitFor(s.ID, "disconnected", func(s Thread) bool { return s.State == StateDisconnected })
	if _, err := e.m.reconnect(e.ctx(), s.ID); err != nil {
		t.Fatal(err)
	}
	if argv := e.spec(s.ID).Argv; argOf(argv, "--add-dir") != dir {
		t.Errorf("reconnect argv = %q", argv)
	}

	off := newEnv(t)
	plain := off.create(CreateOptions{})
	if argv := off.spec(plain.ID).Argv; slices.Contains(argv, "--add-dir") {
		t.Errorf("argv without an attachments dir = %q", argv)
	}
	if _, err := off.m.StageAttachment(off.ctx(), "a.png", "image/png", pngData, 0); !errors.Is(err, ErrFailedPrecondition) {
		t.Errorf("staging without a dir: %v", err)
	}
}

// noPdfinfo hides pdfinfo from the test, as on a CI runner without poppler.
func noPdfinfo(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	old := pdfinfoFallbacks
	pdfinfoFallbacks = nil
	t.Cleanup(func() { pdfinfoFallbacks = old })
}

// TestStageAttachmentPDFPages: the page count is settled at stage time and recorded
// in the file name: pdfinfo's, else the hint, else the size estimate ("~").
func TestStageAttachmentPDFPages(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "attachments")
	e := newEnv(t, func(o *Options) { o.AttachmentsDir = dir })
	stage := func(data []byte, hint int) string {
		t.Helper()
		p, err := e.m.StageAttachment(e.ctx(), "a.pdf", "application/pdf", data, hint)
		if err != nil {
			t.Fatal(err)
		}
		if got, err := os.ReadFile(p); err != nil || !bytes.Equal(got, data) {
			t.Fatalf("staged %q: %d bytes, %v", p, len(got), err)
		}
		if _, err := os.Stat(filepath.Join(dir, filepath.Base(p)[:32]+".pdf")); err == nil {
			t.Errorf("the uncounted file is left next to %q", p)
		}
		return filepath.Base(p)
	}
	t.Run("pdfinfo", func(t *testing.T) {
		if pdfinfoPath() == "" {
			t.Skip("pdfinfo not installed")
		}
		// pdfinfo wins over a wrong hint.
		if name := stage(testPDF(3, 0), 7); !regexp.MustCompile(`^[0-9a-f]{32}-3p\.pdf$`).MatchString(name) {
			t.Errorf("name = %q", name)
		}
	})
	t.Run("without pdfinfo", func(t *testing.T) {
		noPdfinfo(t)
		for _, tc := range []struct {
			name string
			data []byte
			hint int
			want string
		}{
			{"hint", testPDF(3, 0), 150, `-150p\.pdf`},
			{"no hint, estimate", testPDF(3, 250<<10), 0, `-~3p\.pdf`},
			{"no hint, tiny", testPDF(30, 0), 0, `-~1p\.pdf`},
		} {
			t.Run(tc.name, func(t *testing.T) {
				if name := stage(tc.data, tc.hint); !regexp.MustCompile(`^[0-9a-f]{32}` + tc.want + `$`).MatchString(name) {
					t.Errorf("name = %q, want …%s", name, tc.want)
				}
			})
		}
	})
}

// TestStageAttachmentFile: a file staged by path gets the bytes path's sniffing,
// limits, page count and naming; the path must be absolute and name a regular file.
func TestStageAttachmentFile(t *testing.T) {
	noPdfinfo(t)
	dir := filepath.Join(t.TempDir(), "attachments")
	e := newEnv(t, func(o *Options) { o.AttachmentsDir = dir })
	src := t.TempDir()
	write := func(name string, data []byte) string {
		t.Helper()
		p := filepath.Join(src, name)
		if err := os.WriteFile(p, data, 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	// sparse is a file of size bytes starting with head, without writing them all.
	sparse := func(name string, head []byte, size int64) string {
		t.Helper()
		p := write(name, head)
		if err := os.Truncate(p, size); err != nil {
			t.Fatal(err)
		}
		return p
	}
	fifo := filepath.Join(src, "fifo")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name    string
		path    string
		mime    string
		pages   int
		want    string // the staged file name's pattern after the 32 hex stem
		wantErr error
		errText string
	}{
		{name: "png", path: write("shot.png", pngData), want: `\.png`},
		{name: "jpeg named .png", path: write("photo.png", jpegData), want: `\.jpg`},
		{name: "no extension", path: write("README", gifData), want: `\.gif`},
		{name: "declared type checked", path: write("w.webp", webpData), mime: "image/webp", want: `\.webp`},
		{name: "pdf with the hint", path: write("doc.pdf", testPDF(3, 0)), pages: 3, want: `-3p\.pdf`},
		{name: "pdf estimate", path: write("big.pdf", testPDF(3, 250<<10)), want: `-~3p\.pdf`},
		{name: "pdf over the image limit", path: sparse("large.pdf", pdfData, MaxAttachmentBytes+1), want: `-~103p\.pdf`},
		{name: "text", path: write("notes.txt", []byte("hello, plain text")), wantErr: ErrInvalidArgument, errText: `attachment type "text/plain; charset=utf-8" (want image/png`},
		{name: "svg", path: write("logo.svg", []byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`)), wantErr: ErrInvalidArgument, errText: `attachment type "text/plain; charset=utf-8"`},
		{name: "declared mismatch", path: write("a.png", []byte("#!/bin/sh\n")), mime: "image/png", wantErr: ErrInvalidArgument, errText: "declared image/png but its content is"},
		{name: "declared unsupported", path: write("b.png", pngData), mime: "text/plain", wantErr: ErrInvalidArgument, errText: `attachment type "text/plain"`},
		{name: "image over cap", path: sparse("huge.png", pngData, MaxAttachmentBytes+1), wantErr: ErrInvalidArgument, errText: "the limit for an image is 10 MiB"},
		{name: "pdf over cap", path: sparse("huge.pdf", pdfData, MaxPDFAttachmentBytes+1), wantErr: ErrInvalidArgument, errText: "the limit for a PDF is 20 MiB"},
		{name: "empty", path: write("empty.png", nil), wantErr: ErrInvalidArgument, errText: "attachment is empty"},
		{name: "missing", path: filepath.Join(src, "gone.png"), wantErr: ErrNotFound, errText: `attachment "` + src + `/gone.png" does not exist`},
		{name: "relative", path: "shot.png", wantErr: ErrInvalidArgument, errText: "not absolute"},
		{name: "directory", path: src, wantErr: ErrInvalidArgument, errText: "is a directory"},
		{name: "fifo", path: fifo, wantErr: ErrInvalidArgument, errText: "not a regular file"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p, err := e.m.StageAttachmentFile(e.ctx(), tt.path, tt.mime, tt.pages, nil)
			if tt.wantErr != nil {
				if !errors.Is(err, tt.wantErr) || !strings.Contains(fmt.Sprint(err), tt.errText) {
					t.Fatalf("err = %v, want %v containing %q", err, tt.wantErr, tt.errText)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if filepath.Dir(p) != dir || !regexp.MustCompile(`^[0-9a-f]{32}`+tt.want+`$`).MatchString(filepath.Base(p)) {
				t.Fatalf("path = %q, want …%s", p, tt.want)
			}
			want, _ := os.ReadFile(tt.path)
			got, err := os.ReadFile(p)
			if err != nil || !bytes.Equal(got, want) {
				t.Fatalf("staged %d bytes, %v; want %d", len(got), err, len(want))
			}
			if fi, err := os.Stat(p); err != nil || fi.Mode().Perm() != 0o600 {
				t.Errorf("staged file = %v, %v", fi, err)
			}
		})
	}
	// A file that is staged already is itself: the composer hands thread.send its own.
	staged, err := e.m.StageAttachmentFile(e.ctx(), write("a, b.png", pngData), "", 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := e.m.StageAttachmentFile(e.ctx(), staged, "", 0, nil); err != nil || again != staged {
		t.Errorf("staged again as %q, %v; want %q", again, err, staged)
	}
	// The caller's opener reads what is not staged yet, and its refusal is the answer; a file
	// staged already is itself, whatever the opener would say.
	refused := fmt.Errorf("%w: attachment: may not be read", ErrInvalidArgument)
	refuse := func(string) (*os.File, error) { return nil, refused }
	if _, err := e.m.StageAttachmentFile(e.ctx(), write("kept.png", pngData), "", 0, refuse); !errors.Is(err, refused) || err.Error() != refused.Error() {
		t.Errorf("refused by the opener: %v", err)
	}
	if again, err := e.m.StageAttachmentFile(e.ctx(), staged, "", 0, refuse); err != nil || again != staged {
		t.Errorf("a staged file with an opener that refuses: %q, %v", again, err)
	}
	gone := func(string) (*os.File, error) { return nil, fs.ErrNotExist }
	if _, err := e.m.StageAttachmentFile(e.ctx(), filepath.Join(src, "x.png"), "", 0, gone); !errors.Is(err, ErrNotFound) {
		t.Errorf("an opener that finds nothing: %v", err)
	}
	// Refusals leave nothing behind: only the eight staged files are there.
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 8 {
		t.Errorf("attachments dir has %d entries, %v; want 8", len(entries), err)
	}

	off := newEnv(t)
	if _, err := off.m.StageAttachmentFile(off.ctx(), write("c.png", pngData), "", 0, nil); !errors.Is(err, ErrFailedPrecondition) {
		t.Errorf("staging without a dir: %v", err)
	}
}

func TestStagedPDFPages(t *testing.T) {
	t.Parallel()
	const hex = "0123456789abcdef0123456789abcdef"
	tests := []struct {
		name  string
		pages int
		exact bool
		ok    bool
	}{
		{hex + "-12p.pdf", 12, true, true},
		{hex + "-~3p.pdf", 3, false, true},
		{hex + "-1p.pdf", 1, true, true},
		{hex + ".pdf", 0, false, false},
		{hex + "-0p.pdf", 0, false, false},
		{hex + "-p.pdf", 0, false, false},
		{hex + "-12p.png", 0, false, false},
		{"0123-12p.pdf", 0, false, false},
		{hex + "-12.pdf", 0, false, false},
		{hex + "-~~3p.pdf", 0, false, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			n, exact, ok := stagedPDFPages("/attachments/" + tt.name)
			if n != tt.pages || exact != tt.exact || ok != tt.ok {
				t.Errorf("= %d, %v, %v; want %d, %v, %v", n, exact, ok, tt.pages, tt.exact, tt.ok)
			}
		})
	}
	if got := pdfFileName(hex, 12, true); got != hex+"-12p.pdf" {
		t.Errorf("pdfFileName exact = %q", got)
	}
	if got := pdfFileName(hex, 3, false); got != hex+"-~3p.pdf" {
		t.Errorf("pdfFileName estimate = %q", got)
	}
}

func TestCheckAttachments(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	dir := filepath.Join(root, "attachments")
	if err := os.MkdirAll(filepath.Join(dir, "sub"), 0o700); err != nil {
		t.Fatal(err)
	}
	ok := filepath.Join(dir, "a.png")
	outside := filepath.Join(root, "b.png")
	for _, p := range []string{ok, outside, filepath.Join(dir, "sub", "c.png")} {
		if err := os.WriteFile(p, pngData, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	counted := filepath.Join(dir, "0123456789abcdef0123456789abcdef-~3p.pdf")
	uncounted := filepath.Join(dir, "0123456789abcdef0123456789abcdef.pdf")
	for _, p := range []string{counted, uncounted} {
		if err := os.WriteFile(p, pdfData, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	link := filepath.Join(dir, "link.png")
	if err := os.Symlink(outside, link); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name  string
		dir   string
		paths []string
		ok    bool
	}{
		{"none", "", nil, true},
		{"staged", dir, []string{ok}, true},
		{"staged, uncleaned", dir, []string{dir + "/sub/../a.png"}, true},
		{"pdf, both name shapes", dir, []string{counted, uncounted}, true},
		{"outside", dir, []string{outside}, false},
		{"escapes with dot-dot", dir, []string{dir + "/../b.png"}, false},
		{"nested", dir, []string{filepath.Join(dir, "sub", "c.png")}, false},
		{"relative", dir, []string{"attachments/a.png"}, false},
		{"missing", dir, []string{filepath.Join(dir, "gone.png")}, false},
		{"directory", dir, []string{filepath.Join(dir, "sub")}, false},
		{"symlink", dir, []string{link}, false},
		{"disabled", "", []string{ok}, false},
		{"one bad of two", dir, []string{ok, outside}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := checkAttachments(tt.dir, tt.paths)
			if tt.ok {
				if err != nil || len(got) != len(tt.paths) {
					t.Fatalf("checkAttachments = %q, %v", got, err)
				}
				for i, p := range got {
					if p != filepath.Clean(tt.paths[i]) || (filepath.Ext(p) == ".png" && p != ok) {
						t.Errorf("cleaned path %q", p)
					}
				}
				return
			}
			if !errors.Is(err, ErrInvalidArgument) {
				t.Fatalf("err = %v, want invalid argument", err)
			}
		})
	}
}

func TestCreateRejectsForeignAttachments(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "attachments")
	e := newEnv(t, func(o *Options) { o.AttachmentsDir = dir })
	secret := filepath.Join(t.TempDir(), "id_rsa")
	_ = os.WriteFile(secret, []byte("x"), 0o600)
	if _, err := e.m.Create(e.ctx(), CreateOptions{WorktreePath: e.wt, InitialPrompt: "x", Attachments: []string{secret}}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("err = %v", err)
	}
	if n := len(e.m.Snapshot().Threads); n != 0 {
		t.Errorf("%d threads", n)
	}
}

func TestReapAttachmentsOnTick(t *testing.T) {
	t.Parallel()
	const maxAge = time.Hour
	start := time.Date(2026, 10, 9, 12, 0, 0, 0, time.UTC)
	// Ages are relative to start; the clock advances by 45m before the ticks that
	// should reap, so "aging" files cross maxAge only on a later tick.
	tests := []struct {
		name      string
		age       time.Duration
		dir       bool
		keptStart bool
		keptTick  bool
	}{
		{name: "expired.png", age: 2 * time.Hour, keptStart: false, keptTick: false},
		{name: "aging.png", age: 30 * time.Minute, keptStart: true, keptTick: false},
		{name: "fresh.png", age: 0, keptStart: true, keptTick: true},
		{name: ".hidden", age: 48 * time.Hour, keptStart: true, keptTick: true},
		{name: "olddir", age: 48 * time.Hour, dir: true, keptStart: true, keptTick: true},
	}
	dir := filepath.Join(t.TempDir(), "attachments")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, tt := range tests {
		p := filepath.Join(dir, tt.name)
		var err error
		if tt.dir {
			err = os.Mkdir(p, 0o700)
		} else {
			err = os.WriteFile(p, pngData, 0o600)
		}
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, start.Add(-tt.age), start.Add(-tt.age)); err != nil {
			t.Fatal(err)
		}
	}
	var clock atomic.Int64
	clock.Store(start.UnixNano())
	newEnv(t, func(o *Options) {
		o.AttachmentsDir = dir
		o.AttachmentMaxAge = maxAge
		o.AttachmentReapInterval = 10 * time.Millisecond
		o.Now = func() time.Time { return time.Unix(0, clock.Load()).UTC() }
	})
	exists := func(name string) bool {
		_, err := os.Lstat(filepath.Join(dir, name))
		return err == nil
	}
	// The start reap runs inside New; ticks at the unchanged clock change nothing.
	time.Sleep(50 * time.Millisecond)
	for _, tt := range tests {
		if got := exists(tt.name); got != tt.keptStart {
			t.Errorf("after start: %s kept = %v, want %v", tt.name, got, tt.keptStart)
		}
	}
	clock.Store(start.Add(45 * time.Minute).UnixNano())
	deadline := time.Now().Add(5 * time.Second)
	for exists("aging.png") {
		if time.Now().After(deadline) {
			t.Fatal("aging.png not reaped by a later tick")
		}
		time.Sleep(5 * time.Millisecond)
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := exists(tt.name); got != tt.keptTick {
				t.Errorf("after tick: kept = %v, want %v", got, tt.keptTick)
			}
		})
	}
}

func TestReadAttachment(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "attachments")
	e := newEnv(t, func(o *Options) { o.AttachmentsDir = dir })
	p, err := e.m.StageAttachment(e.ctx(), "a.jpg", "image/jpeg", jpegData, 0)
	if err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "x.png")
	if err := os.WriteFile(outside, pngData, 0o600); err != nil {
		t.Fatal(err)
	}
	text := filepath.Join(dir, "notes.txt")
	if err := os.WriteFile(text, []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, path string
		want       error
	}{
		{"staged", p, nil},
		{"unclean path", dir + "/./" + filepath.Base(p), nil},
		{"outside the dir", outside, ErrNotFound},
		{"escape", dir + "/../" + filepath.Base(outside), ErrNotFound},
		{"relative", filepath.Base(p), ErrNotFound},
		{"missing", filepath.Join(dir, "gone.png"), ErrNotFound},
		{"not an image", text, ErrInvalidArgument},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data, mimeType, err := e.m.ReadAttachment(e.ctx(), tc.path)
			if tc.want != nil {
				if !errors.Is(err, tc.want) {
					t.Fatalf("err = %v, want %v", err, tc.want)
				}
				return
			}
			if err != nil || mimeType != "image/jpeg" || !bytes.Equal(data, jpegData) {
				t.Fatalf("= %d bytes, %q, %v", len(data), mimeType, err)
			}
		})
	}
	off := newEnv(t)
	if _, _, err := off.m.ReadAttachment(off.ctx(), p); !errors.Is(err, ErrNotFound) {
		t.Errorf("without an attachments dir: %v", err)
	}
}

func TestMessageAttachments(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	file := func(name string, head []byte, size int64) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, head, 0o600); err != nil {
			t.Fatal(err)
		}
		if size > int64(len(head)) {
			if err := os.Truncate(p, size); err != nil {
				t.Fatal(err)
			}
		}
		return p
	}
	const mib = 1 << 20
	img1 := file("1.png", pngData, 9*mib)
	img2 := file("2.png", pngData, 9*mib)
	img3 := file("3.png", pngData, 9*mib)
	// No count in the name: the size estimate, about 205 pages, never inline.
	long := file("long.pdf", testPDF(30, 20*mib-8<<10), 0)
	short := file("short.pdf", testPDF(2, 0), 0)
	// The name's count wins over pdfinfo and the size: 150 pages in 900 KB never goes
	// whole; a large one counted at 3 pages does, and counts against the limit.
	const stem = "0123456789abcdef0123456789abcdef"
	manyPages := file(stem+"-150p.pdf", testPDF(2, 900<<10), 0)
	fewPages := file("fedcba9876543210fedcba9876543210-~3p.pdf", testPDF(30, 9*mib), 0)
	tests := []struct {
		name   string
		paths  []string
		ok     bool
		inline []bool
	}{
		{"none", nil, true, nil},
		{"two images", []string{img1, img2}, true, []bool{true, true}},
		{"three images over the message limit", []string{img1, img2, img3}, false, nil},
		{"a long pdf does not count", []string{img1, long, img2}, true, []bool{true, false, true}},
		{"short pdf with images", []string{short, img1, img2}, true, []bool{true, true, true}},
		{"counted in the name: long", []string{manyPages, img1, img2}, true, []bool{false, true, true}},
		{"counted in the name: short, over the message limit", []string{fewPages, img1, img2}, false, nil},
		{"counted in the name: short", []string{fewPages, img1}, true, []bool{true, true}},
		{"not staged", []string{"/etc/hosts"}, false, nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := messageAttachments(dir, tt.paths)
			if !tt.ok {
				if !errors.Is(err, ErrInvalidArgument) {
					t.Fatalf("err = %v, want invalid argument", err)
				}
				return
			}
			if err != nil || !slices.Equal(attachmentPaths(got), tt.paths) {
				t.Fatalf("= %v, %v", got, err)
			}
			for i, a := range got {
				if a.inline() != tt.inline[i] || a.pdf != strings.HasSuffix(a.path, ".pdf") {
					t.Errorf("%s: %+v, want inline %v", filepath.Base(a.path), a, tt.inline[i])
				}
			}
		})
	}
	if got, err := messageAttachments(dir, []string{manyPages, fewPages}); err != nil ||
		got[0].pages != 150 || !got[0].exact || got[1].pages != 3 || got[1].exact {
		t.Errorf("counts from the names = %+v, %v", got, err)
	}
	if _, err := messageAttachments(dir, []string{img1, img2, img3}); err == nil || !strings.Contains(err.Error(), "24 MiB") {
		t.Errorf("message limit error %v does not name the limit", err)
	}
}

func TestReadAttachmentPDF(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "attachments")
	e := newEnv(t, func(o *Options) { o.AttachmentsDir = dir })
	// Over the image limit, within the PDF one.
	data := testPDF(2, MaxAttachmentBytes)
	p, err := e.m.StageAttachment(e.ctx(), "a.pdf", "application/pdf", data, 0)
	if err != nil || filepath.Ext(p) != ".pdf" {
		t.Fatalf("stage = %q, %v", p, err)
	}
	got, mimeType, err := e.m.ReadAttachment(e.ctx(), p)
	if err != nil || mimeType != "application/pdf" || !bytes.Equal(got, data) {
		t.Fatalf("read = %d bytes, %q, %v", len(got), mimeType, err)
	}
	// A large image (written behind the daemon's back) is still refused.
	big := filepath.Join(dir, "big.png")
	if err := os.WriteFile(big, append(bytes.Clone(pngData), make([]byte, MaxAttachmentBytes)...), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := e.m.ReadAttachment(e.ctx(), big); err == nil {
		t.Error("an image over its limit was read")
	}
	if _, err := e.m.StageAttachment(e.ctx(), "b.pdf", "application/pdf", testPDF(1, MaxPDFAttachmentBytes), 0); err == nil || !strings.Contains(err.Error(), "20 MiB") {
		t.Errorf("a PDF over its limit: %v", err)
	}
}
