package daemon

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/preview"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/internal/theme"
)

// page.export reads the page as its tab does, through the pages listener on its own origin: the
// app's theme and library, its own files, and nothing the page could not read.
func TestPageExportReadsAsThePage(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	p := paths.New(filepath.Join(root, ".code-foundry"))
	for rel, body := range map[string]string{
		"site/page.html": `<link rel="stylesheet" href="/cf/v1/theme.css"><link rel="stylesheet" href="/cf/v1/ui.css">` +
			`<link rel="stylesheet" href="style.css"><script src="/cf/v1/bridge.js"></script><script src="/cf/v1/jsx.js"></script>` +
			`<img src="../secret.png"><img src="link.png"><img src="token.png">`,
		"site/style.css":          `body{color:red}`,
		"secret.png":              "SECRET",
		".code-foundry/token.txt": "x",
	} {
		f := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(f), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(f, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	// A link in the page's folder that leads out of it is not read, as the tab does not read it,
	// nor one into what the preview guards.
	for link, to := range map[string]string{"site/link.png": "secret.png", "site/token.png": ".code-foundry/token.txt"} {
		if err := os.Symlink(filepath.Join(root, to), filepath.Join(root, link)); err != nil {
			t.Fatal(err)
		}
	}
	grants := preview.NewGrants(preview.NewFloor(root, p))
	files := api.NewFilesystem(root, projecttest.New(nil), grants).WithPagesPort(4242)
	live := theme.NewLive()
	if err := live.Publish(theme.DefaultFrame(theme.SchemeDark)); err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.DiscardHandler)
	export := pageExporter(files, pagesHandler(newPageRoutes(grants, live, log), grantHost(grants, live, log)))
	out, warnings, err := export(context.Background(), filepath.Join(root, "site", "page.html"))
	if err != nil {
		t.Fatal(err)
	}
	html := string(out)
	for _, want := range []string{"<style>body{color:red}</style>", "--", "@font-face", "data:font/woff2;base64,", `<script src="/cf/v1/jsx.js">`} {
		if !strings.Contains(html, want) {
			t.Errorf("the export has no %s", want)
		}
	}
	if strings.Contains(html, "bridge.js") || strings.Contains(html, "U0VDUkVU") { // SECRET in base64
		t.Errorf("the export has the bridge, or not just what the page reads:\n%s", html)
	}
	joined := strings.Join(warnings, "\n")
	for _, want := range []string{"bridge", "/cf/v1/jsx.js", "/secret.png is left out", "/link.png is left out", "/token.png is left out"} {
		if !strings.Contains(joined, want) {
			t.Errorf("no warning about %s in\n%s", want, joined)
		}
	}
}
