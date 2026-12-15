package daemon

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/skills"
	"github.com/alexwaumann/code-foundry/internal/store/page"
)

// The welcome page is trusted after every start, also when an older build that kept no
// trust had already placed the same bytes; one the user stopped trusting stays that way.
func TestPlaceWelcomeTrust(t *testing.T) {
	tests := []struct {
		name        string
		placed      bool // a build that kept no trust placed this page before
		revoked     bool
		wantTrusted bool
	}{
		{name: "first start", wantTrusted: true},
		{name: "placed by an older build", placed: true, wantTrusted: true},
		{name: "the user stopped trusting it", revoked: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx := context.Background()
			log := slog.New(slog.DiscardHandler)
			home, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			root := filepath.Join(home, ".code-foundry", "pages")
			if err := os.MkdirAll(root, 0o700); err != nil {
				t.Fatal(err)
			}
			pages, err := page.New(ctx, page.Options{DB: dbtest.Open(t), Home: home, PagesRoot: root, StorageRoot: filepath.Join(home, ".code-foundry", "page-file-storage")})
			if err != nil {
				t.Fatal(err)
			}
			path := skills.WelcomePath(root)
			if tt.placed {
				if _, err := skills.PlaceWelcome(root); err != nil {
					t.Fatal(err)
				}
			}
			placeWelcome(ctx, log, root, pages)
			if tt.revoked {
				a, err := pages.Access(ctx, path)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := pages.SetTrust(ctx, path, a.TrustRevision, "untrust"); err != nil {
					t.Fatal(err)
				}
			}
			placeWelcome(ctx, log, root, pages) // the next start: nothing to write
			a, err := pages.Access(ctx, path)
			if err != nil {
				t.Fatal(err)
			}
			if a.Trusted != tt.wantTrusted {
				t.Errorf("trusted = %v, want %v", a.Trusted, tt.wantTrusted)
			}
		})
	}
}
