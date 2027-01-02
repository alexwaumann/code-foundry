package project

import (
	"os"
	"testing"
)

// FolderGone follows the folder: set when it is not there, cleared when it is back or the project
// is located where it went, and never set for a folder that is there but that git fails in.
func TestFolderGoneFollowsTheFolder(t *testing.T) {
	f := newFixture(t)
	fr := &failingRunner{}
	h := startHarness(t, "", Options{Runner: fr})
	r, err := h.store.Register(t.Context(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	check := func(when string, gone bool) {
		t.Helper()
		if err := h.store.Refresh(t.Context(), r.ID); err != nil {
			t.Fatal(err)
		}
		p := h.mustProject(t, r.ID)
		if p.FolderGone != gone {
			t.Errorf("%s: FolderGone = %v (error %q); want %v", when, p.FolderGone, p.Error, gone)
		}
		if gone && p.Error != errFolderGone.Error() {
			t.Errorf("%s: error = %q; want %q", when, p.Error, errFolderGone)
		}
	}
	check("registered", false)

	fr.list.Store(true)
	check("git failing in it", false)
	fr.list.Store(false)

	away := f.project + "-away"
	if err := os.Rename(f.project, away); err != nil {
		t.Fatal(err)
	}
	check("moved away", true)
	if err := os.Rename(away, f.project); err != nil {
		t.Fatal(err)
	}
	check("back", false)

	if err := os.Rename(f.project, away); err != nil {
		t.Fatal(err)
	}
	check("moved away again", true)
	if _, err := h.store.Locate(t.Context(), r.ID, away); err != nil {
		t.Fatal(err)
	}
	if p := h.mustProject(t, r.ID); p.FolderGone || p.Path != away {
		t.Errorf("located: FolderGone = %v at %s; want false at %s", p.FolderGone, p.Path, away)
	}
	check("located, refreshed", false)
}
