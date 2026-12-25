package command_test

import (
	"context"
	"encoding/base64"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/internal/store/unsaved"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// writeHome is a home with Code Foundry's folder in it, a checkout, a folder beside home, and
// file.write registered with the daemon's writer.
type writeHome struct {
	root, outside, checkout, own string
	reg                          *command.Registry
	// unsaved holds the window's unsaved text.
	unsaved *unsaved.Store
}

func newWriteHome(t *testing.T) writeHome {
	t.Helper()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(base, "home")
	h := writeHome{root: root, outside: filepath.Join(base, "outside"), checkout: filepath.Join(root, "src", "app"), own: filepath.Join(root, ".code-foundry")}
	for _, d := range []string{"src/app/.git", ".ssh", ".code-foundry/worktrees/app/wt", ".code-foundry/artifacts/s-1", ".code-foundry/plugins"} {
		if err := os.MkdirAll(filepath.Join(root, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(h.outside, 0o755); err != nil {
		t.Fatal(err)
	}
	for rel, body := range map[string]string{"src/app/rows.csv": "old\n", ".code-foundry/daemon.token": "secret", ".code-foundry/settings.toml": "[ui]\n"} {
		if err := os.WriteFile(filepath.Join(root, rel), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for link, target := range map[string]string{
		"src/app/token":  ".code-foundry/daemon.token",
		"src/app/plugin": ".code-foundry/plugins",
		"src/app/rows":   "src/app/rows.csv",
	} {
		if err := os.Symlink(filepath.Join(root, target), filepath.Join(root, link)); err != nil {
			t.Fatal(err)
		}
	}
	grants := preview.NewGrants(preview.NewFloor(root, paths.New(h.own)))
	h.reg, h.unsaved = newRegistry(), unsaved.New(nil)
	if err := command.RegisterFileWrite(h.reg, command.FileWriteDeps{Files: api.NewFilesystem(root, projecttest.New(nil), grants), Unsaved: h.unsaved}); err != nil {
		t.Fatal(err)
	}
	return h
}

var (
	writeCLI    = command.Context{Origin: command.OriginCLI}
	writePage   = command.Context{ActiveThreadID: "s-1", Origin: command.OriginPage}
	writeThread = command.Context{}.ByAgent("s-1")
)

func (h writeHome) read(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func (h writeHome) etag(t *testing.T, p string) string {
	t.Helper()
	fi, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	return fsx.RevisionOf(fi)
}

// It writes wherever the user can, outside home and in keys' folders too, and in Code Foundry's
// folder only where threads write anyway. Where a link leads is what counts.
func TestFileWritePlaces(t *testing.T) {
	h := newWriteHome(t)
	tests := []struct {
		name, path string
		// lands is where the file is, when that is not path; "" for path.
		lands string
		why   string
	}{
		{name: "a checkout", path: filepath.Join(h.checkout, "new.csv")},
		{name: "outside home", path: filepath.Join(h.outside, "new.txt")},
		{name: "a dot file", path: filepath.Join(h.checkout, ".env")},
		{name: "git's folder", path: filepath.Join(h.checkout, ".git", "info")},
		{name: "a keys folder", path: filepath.Join(h.root, ".ssh", "config")},
		{name: "a worktree the app made", path: filepath.Join(h.own, "worktrees/app/wt/new.go")},
		{name: "a thread's artifacts", path: filepath.Join(h.own, "artifacts/s-1/page.html")},
		{name: "the daemon's token", path: filepath.Join(h.own, "daemon.token"), why: "Code Foundry's own data"},
		{name: "the settings", path: filepath.Join(h.own, "settings.toml"), why: "Code Foundry's own data"},
		{name: "a new file in its folder", path: filepath.Join(h.own, "new.txt"), why: "Code Foundry's own data"},
		{name: "a link to the token", path: filepath.Join(h.checkout, "token"), why: "Code Foundry's own data"},
		{name: "a link into its plugins", path: filepath.Join(h.checkout, "plugin", "x.js"), why: "Code Foundry's own data"},
		{name: "a missing folder", path: filepath.Join(h.checkout, "missing", "x"), why: "does not exist"},
		{name: "a folder", path: filepath.Join(h.checkout, ".git"), why: "directory"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res, err := h.reg.Invoke(context.Background(), writeThread, "file.write", map[string]string{"path": tt.path, "text": "x\n"})
			if tt.why != "" {
				var ae *command.ArgError
				if !errors.As(err, &ae) || !strings.Contains(err.Error(), tt.why) {
					t.Fatalf("err = %v, want an arg error saying %q", err, tt.why)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			got := res.JSON.(pageapi.FileWritten)
			if got.Path != tt.path || !got.Created || got.Size != 2 || got.Etag != h.etag(t, tt.path) {
				t.Errorf("JSON = %+v", got)
			}
			if body := h.read(t, tt.path); body != "x\n" {
				t.Errorf("%s = %q", tt.path, body)
			}
		})
	}
	for _, p := range []string{"daemon.token", "settings.toml"} {
		if got := h.read(t, filepath.Join(h.own, p)); got == "x\n" {
			t.Errorf("%s was written", p)
		}
	}
}

// A file that is there is replaced only with its etag. Otherwise nothing is written, the code is
// changed and the message has the etag it has now.
func TestFileWriteReplaces(t *testing.T) {
	ctx := context.Background()
	h := newWriteHome(t)
	rows := filepath.Join(h.checkout, "rows.csv")
	changed := func(t *testing.T, err error, says ...string) {
		t.Helper()
		var coded *pageapi.Error
		if !errors.As(err, &coded) || coded.Code != pageapi.Changed || !command.IsFailed(err) {
			t.Fatalf("err = %v, want a failure with the code changed", err)
		}
		for _, s := range says {
			if !strings.Contains(err.Error(), s) {
				t.Errorf("err = %v, want it to say %q", err, s)
			}
		}
	}
	old := h.etag(t, rows)

	_, err := h.reg.Invoke(ctx, writePage, "file.write", map[string]string{"path": rows, "text": "new\n"})
	changed(t, err, "is there already", "pass etag "+old)
	_, err = h.reg.Invoke(ctx, writePage, "file.write", map[string]string{"path": rows, "text": "new\n", "create": "true"})
	changed(t, err, "create wrote nothing", old)
	if got := h.read(t, rows); got != "old\n" {
		t.Fatalf("a refusal wrote %q", got)
	}

	res, err := h.reg.Invoke(ctx, writePage, "file.write", map[string]string{"path": rows, "text": "new\n", "etag": old})
	if err != nil {
		t.Fatal(err)
	}
	written := res.JSON.(pageapi.FileWritten)
	if written.Created || written.Etag == old || written.Etag != h.etag(t, rows) || !strings.HasPrefix(res.Message, "replaced ") {
		t.Errorf("result %+v, %q", written, res.Message)
	}
	_, err = h.reg.Invoke(ctx, writePage, "file.write", map[string]string{"path": rows, "text": "again\n", "etag": old})
	changed(t, err, "changed since that etag", written.Etag)
	if got := h.read(t, rows); got != "new\n" {
		t.Fatalf("a stale etag wrote %q", got)
	}

	// Through a link: the etag is the file's it leads to.
	if _, err := h.reg.Invoke(ctx, writeCLI, "file.write", map[string]string{"path": filepath.Join(h.checkout, "rows"), "text": "linked\n", "etag": written.Etag}); err != nil {
		t.Fatal(err)
	}
	if got := h.read(t, rows); got != "linked\n" {
		t.Errorf("rows.csv = %q", got)
	}

	if err := os.Remove(rows); err != nil {
		t.Fatal(err)
	}
	_, err = h.reg.Invoke(ctx, writePage, "file.write", map[string]string{"path": rows, "text": "x", "etag": written.Etag})
	changed(t, err, "nothing is at", "leave the etag out")
	_, err = h.reg.Invoke(ctx, writePage, "file.write", map[string]string{"path": rows, "text": "x", "etag": "e", "create": "true"})
	if ae := (*command.ArgError)(nil); !errors.As(err, &ae) {
		t.Errorf("etag and create: %v, want an arg error", err)
	}
}

func TestFileWriteContents(t *testing.T) {
	png := []byte{0x89, 'P', 'N', 'G', 0, 1, 2}
	tests := []struct {
		name string
		args map[string]string
		want string
		why  string
	}{
		{name: "text", args: map[string]string{"text": "héllo"}, want: "héllo"},
		{name: "empty text", args: map[string]string{"text": ""}, want: ""},
		{name: "bytes", args: map[string]string{"contents": base64.StdEncoding.EncodeToString(png)}, want: string(png)},
		{name: "none", args: map[string]string{}, why: "needs what the file is to hold"},
		{name: "both", args: map[string]string{"text": "a", "contents": "YQ=="}, why: "once"},
		{name: "not base64", args: map[string]string{"contents": "not base64!"}, why: "is not base64"},
		{name: "at the cap", args: map[string]string{"text": strings.Repeat("x", command.MaxWriteBytes)}, want: strings.Repeat("x", command.MaxWriteBytes)},
		{name: "past the cap", args: map[string]string{"text": strings.Repeat("x", command.MaxWriteBytes+1)}, why: "at most 1.0 MiB"},
		{name: "past the cap in bytes", args: map[string]string{"contents": base64.StdEncoding.EncodeToString(make([]byte, command.MaxWriteBytes+3))}, why: "at most"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := newWriteHome(t)
			p := filepath.Join(h.checkout, "new.bin")
			args := maps.Clone(tt.args)
			args["path"] = p
			_, err := h.reg.Invoke(context.Background(), writeThread, "file.write", args)
			if tt.why != "" {
				var ae *command.ArgError
				if !errors.As(err, &ae) || !strings.Contains(err.Error(), tt.why) {
					t.Fatalf("err = %v, want an arg error saying %q", err, tt.why)
				}
				if _, serr := os.Stat(p); serr == nil {
					t.Error("a file was made")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got := h.read(t, p); got != tt.want {
				t.Errorf("file has %d bytes, want %d", len(got), len(tt.want))
			}
		})
	}
}

// Nobody is asked: not a page, a thread or the CLI.
func TestFileWriteAsksNobody(t *testing.T) {
	h := newWriteHome(t)
	for i, uctx := range []command.Context{writePage, writeThread, writeCLI, {Origin: command.OriginPlugin}} {
		p := filepath.Join(h.outside, strings.Repeat("a", i+1))
		_, err := h.reg.Invoke(context.Background(), uctx, "file.write", map[string]string{"path": p, "text": "x"})
		var ce *command.ConfirmError
		if errors.As(err, &ce) || err != nil {
			t.Errorf("%+v: %v", uctx, err)
		}
	}
}
