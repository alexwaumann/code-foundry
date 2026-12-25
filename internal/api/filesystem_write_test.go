package api

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// writeHome is a home with a config home at root/.code-foundry.
func writeHome(t *testing.T) string {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{
		".code-foundry/daemon.token", ".code-foundry/db.sqlite", ".code-foundry/logs/daemon.log",
		".code-foundry/pages/s-1/form.html", ".code-foundry/projects/app/main.go",
		".code-foundry/worktrees/app/wt/main.go",
		".code-foundry/workspaces/w-1/notes.md",
		".ssh/id_ed25519", ".aws/credentials", ".config/gh/hosts.yml", "src/app/main.go", "src/app/CLAUDE.md",
	} {
		p := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("old"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for link, target := range map[string]string{
		".code-foundry/worktrees/app/wt/token":   ".code-foundry/daemon.token",
		"src/app/token":                          ".code-foundry/daemon.token",
		".code-foundry/workspaces/w-1/CLAUDE.md": "src/app/CLAUDE.md",
	} {
		if err := os.Symlink(filepath.Join(root, target), filepath.Join(root, link)); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

// file.open --edit asks the same reach as WriteFile, with the real config home rule.
func TestFilesystemCheckEdit(t *testing.T) {
	tests := []struct {
		name, path string
		code       connect.Code // 0: editable
	}{
		{name: "the daemon's token", path: "~/.code-foundry/daemon.token", code: connect.CodeInvalidArgument},
		{name: "a new file in the config home", path: "~/.code-foundry/notes.md", code: connect.CodeInvalidArgument},
		{name: "a symlink into the config home", path: "~/src/app/token", code: connect.CodeInvalidArgument},
		{name: "a checkout in the config home", path: "~/.code-foundry/projects/app/main.go"},
		{name: "aws credentials", path: "~/.aws/credentials"},
		{name: "a new file", path: "~/src/app/.env"},
		{name: "no directory", path: "~/src/nope/.env", code: connect.CodeInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			root := writeHome(t)
			h := NewFilesystem(root, &projectList{}, testGrants(root))
			got, err := h.CheckEdit(context.Background(), "", tt.path)
			if tt.code != 0 {
				if connect.CodeOf(err) != tt.code {
					t.Fatalf("err = %v, want %v", err, tt.code)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if want := filepath.Join(root, tt.path[2:]); got != want {
				t.Errorf("got %q, want %q", got, want)
			}
		})
	}
}

// Who shows a file is told when it has been written, and by then it is there; a write that
// was refused or met another file's contents wrote nothing.
func TestFilesystemTellsOfWrites(t *testing.T) {
	root := writeHome(t)
	ctx := t.Context()
	dir := filepath.Join(root, "src/app")
	var told []string
	h := NewFilesystem(root, &projectList{}, testGrants(root)).WithWritten(func(path string) <-chan struct{} {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Error(err)
		}
		told = append(told, strings.TrimPrefix(path, dir)+" "+string(b))
		return nil
	})
	for _, w := range []command.FileWrite{
		{Path: filepath.Join(dir, "main.go"), Contents: []byte("edited"), Force: true},
		{Path: filepath.Join(dir, "main.go"), Contents: []byte("conflict"), Etag: "another"},
		{Path: filepath.Join(root, ".code-foundry/daemon.token"), Contents: []byte("refused"), Force: true},
	} {
		_, _ = h.WriteAnywhere(ctx, w)
	}
	for _, w := range []command.ExportWrite{{Dir: dir, Rel: "new.txt", Contents: []byte("exported")}, {Dir: dir, Rel: "new.txt", Contents: []byte("exists")}} {
		if _, _, err := h.ExportFile(ctx, w); err != nil {
			t.Error(err)
		}
	}
	if want := []string{"/main.go edited", "/new.txt exported"}; !slices.Equal(told, want) {
		t.Errorf("told of %q, want %q", told, want)
	}
}
