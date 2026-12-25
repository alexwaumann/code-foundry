package command

import (
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What artifact.list and artifact.edit --version say of the files beside a page.
func TestBesideInText(t *testing.T) {
	at := time.Date(2026, 12, 24, 10, 0, 0, 0, time.Local)
	list := versionLines(pageapi.Artifact{Current: 3, Versions: []pageapi.ArtifactVersion{
		{Number: 1, CreatedAt: at, Size: 10},
		{Number: 2, CreatedAt: at, Size: 10, Assets: 1},
		{Number: 3, CreatedAt: at, Size: 10, Assets: 12, AssetsMissing: 2, ThreadID: "s-1"},
	}})
	for _, want := range []string{
		"* 3  2026-12-24 10:00:00  10 bytes by s-1, 12 files beside it, 2 missing",
		"  2  2026-12-24 10:00:00  10 bytes, 1 file beside it\n",
		"  1  2026-12-24 10:00:00  10 bytes\n",
	} {
		if !strings.Contains(list+"\n", want) {
			t.Errorf("artifact.list says\n%s\nwithout %q", list, want)
		}
	}

	rec := &artifact.Artifact{ID: "a-1", Current: 1, Files: []string{"/p/index.html"}}
	beside := make([]string, 12)
	for i := range beside {
		beside[i] = string(rune('a'+i)) + ".css"
	}
	got := restoredLines(rec, artifact.Restored{Beside: beside, BesideMissing: 1})
	for _, want := range []string{
		"the files beside it are not set back, and these differ now from what version 1 kept, so it may look different: a.css, b.css, c.css, d.css, e.css, f.css, g.css, h.css, i.css, j.css and 2 more",
		"version 1 could not keep 1 file that the page loads",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("artifact.edit --version says\n%s\nwithout %q", got, want)
		}
	}
	if got := restoredLines(rec, artifact.Restored{}); strings.Contains(got, "beside") || strings.Contains(got, "could not keep") {
		t.Errorf("a version with nothing beside it: %q", got)
	}
}
