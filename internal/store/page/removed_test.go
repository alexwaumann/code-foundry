package page

import (
	"context"
	"os"
	"testing"
)

// A removed thread's pages-directory pages lose their storage with the directory; a page
// elsewhere keeps its storage for its other owners.
func TestThreadRemovedStorage(t *testing.T) {
	ctx := context.Background()
	e := newEnv(t)
	own := e.file(e.pages, "t-a/report.html")
	other := e.file(e.home, "notes/board.html")
	theirs := e.file(e.pages, "t-b/x.html")
	for _, p := range []string{own, other, theirs} {
		if err := e.s.RecordCreation(ctx, p); err != nil {
			t.Fatal(err)
		}
		if err := e.s.Record(ctx, "t-a", p, Shown); err != nil {
			t.Fatal(err)
		}
		if _, err := e.s.SetStorage(ctx, p, "k", strp("1")); err != nil {
			t.Fatal(err)
		}
	}
	e.s.ThreadRemoved("t-a")
	for _, tt := range []struct {
		path string
		kept bool
	}{{own, false}, {other, true}, {theirs, true}} {
		dir, _ := e.s.storageOf(real(t, tt.path))
		_, err := os.Stat(dir)
		if kept := err == nil; kept != tt.kept {
			t.Errorf("%s: storage kept %v, want %v", tt.path, kept, tt.kept)
		}
	}
}
