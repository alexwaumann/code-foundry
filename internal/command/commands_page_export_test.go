package command_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// page.export writes what the exporter made with the File tab's writer: a new file, or one there
// after a question, never where that writer does not write, and more than the File tab would.
func TestPageExport(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range []string{"out", ".code-foundry", ".ssh"} {
		if err := os.MkdirAll(filepath.Join(root, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	page := filepath.Join(root, "page.html")
	big := strings.Repeat("x", 3<<20) // over what the File tab writes
	var asked []string
	reg := newRegistry()
	err = command.RegisterPageExport(reg, command.PageExportDeps{
		Export: func(_ context.Context, path string) ([]byte, []string, error) {
			asked = append(asked, path)
			return []byte("<p>" + big), []string{"the bridge is left out"}, nil
		},
		Files: api.NewFilesystem(root, projecttest.New(nil), preview.NewGrants(preview.NewFloor(root, paths.New(filepath.Join(root, ".code-foundry"))))),
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cli := context.Background(), command.Context{Origin: command.OriginCLI}
	to := filepath.Join(root, "out", "page.html")
	res, err := reg.Invoke(ctx, cli, "page.export", map[string]string{"path": page, "to": to})
	if err != nil {
		t.Fatal(err)
	}
	out := res.JSON.(pageapi.PageExported)
	if got, _ := os.ReadFile(to); string(got) != "<p>"+big || out.Replaced || out.Size != len(big)+3 || len(out.Warnings) != 1 {
		t.Errorf("JSON %+v; file %d bytes", out, len(got))
	}
	if !strings.Contains(res.Message, "warning: the bridge is left out") {
		t.Errorf("message %q", res.Message)
	}

	// There now: it asks, and --yes replaces.
	_, err = reg.Invoke(ctx, cli, "page.export", map[string]string{"path": page, "to": to})
	var ask *command.ConfirmError
	if !errors.As(err, &ask) || !strings.HasPrefix(ask.Text(), "Replace "+filepath.Base(to)+"?\nThere is already a file with this name in ") {
		t.Fatalf("err = %v, want the question", err)
	}
	if res, err = reg.Invoke(ctx, cli, "page.export", map[string]string{"path": page, "to": to}, command.Confirmed(true)); err != nil {
		t.Fatal(err)
	}
	if !res.JSON.(pageapi.PageExported).Replaced {
		t.Errorf("JSON %+v", res.JSON)
	}

	for _, tt := range []struct{ name, path, to, arg string }{
		{"not a page", filepath.Join(root, "notes.md"), to, "path"},
		{"not to a page", page, filepath.Join(root, "out", "page.txt"), "to"},
		{"to a dot file", page, filepath.Join(root, "out", ".page.html"), "to"},
		{"into the keys", page, filepath.Join(root, ".ssh", "page.html"), "to"},
		{"into Code Foundry's data", page, filepath.Join(root, ".code-foundry", "page.html"), "to"},
		{"into a folder that is not there", page, filepath.Join(root, "none", "page.html"), "to"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			before := len(asked)
			_, err := reg.Invoke(ctx, cli, "page.export", map[string]string{"path": tt.path, "to": tt.to}, command.Confirmed(true))
			var argErr *command.ArgError
			if !errors.As(err, &argErr) || argErr.Arg != tt.arg {
				t.Errorf("err = %v, want an ArgError for %s", err, tt.arg)
			}
			if _, err := os.Stat(tt.to); err == nil && tt.to != to {
				t.Errorf("%s was written", tt.to)
			}
			if len(asked) != before {
				t.Errorf("the page was read for a call that is refused")
			}
		})
	}
}
