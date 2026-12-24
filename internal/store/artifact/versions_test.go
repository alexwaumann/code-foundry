package artifact

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// Versions and going back, on real files.

func (e *env) turn(thread string) {
	e.working[thread], e.began[thread] = true, time.Now().Add(-time.Millisecond)
}

func (e *env) endTurn(thread string) {
	delete(e.working, thread)
	e.TurnEnded(thread)
}

// history is the versions in a few words: "1:s-lead 2: *3:s-other", * for the current one.
func (e *env) history(id string) string {
	e.t.Helper()
	a, err := e.Get(id)
	if err != nil {
		return "gone"
	}
	var out []string
	for _, v := range a.Versions {
		s := fmt.Sprintf("%d:%s", v.Number, v.ThreadID)
		if v.Number == a.Current {
			s = "*" + s
		}
		out = append(out, s)
	}
	return strings.Join(out, " ")
}

// numbers is the numbers of the versions and the current one: "[1 2 3] current 2".
func (e *env) numbers(id string) string {
	e.t.Helper()
	a, err := e.Get(id)
	if err != nil {
		return "gone"
	}
	var n []int
	for _, v := range a.Versions {
		n = append(n, v.Number)
	}
	return fmt.Sprintf("%v current %d", n, a.Current)
}

// savedTen is a page saved ten times, as "1" to "10": as many versions as are kept.
func savedTen(t *testing.T) (*env, *Artifact, string) {
	e := setup(t)
	page := e.file("s-lead/p.html", "1")
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	for i := 2; i <= MaxVersions; i++ {
		writeFile(t, page, strconv.Itoa(i))
		e.save(a.ID)
	}
	return e, a, page
}

// besideWith is the file beside another in dir that holds text.
func besideWith(t *testing.T, dir, text string) string {
	t.Helper()
	for _, b := range besides(t, dir) {
		if p := filepath.Join(dir, b); read(t, p) == text {
			return p
		}
	}
	t.Fatalf("nothing beside holds %q", text)
	return ""
}

func read(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// kept is what file i of version n holds.
func (e *env) kept(id string, n, i int) string {
	e.t.Helper()
	p, err := e.KeptFile(id, n, i)
	if err != nil {
		e.t.Fatal(err)
	}
	return read(e.t, p)
}

func (e *env) save(id string) *Artifact {
	e.t.Helper()
	a, err := e.Save(context.Background(), id, true)
	if err != nil {
		e.t.Fatal(err)
	}
	return a
}

func (e *env) restore(id string, n int) Restored {
	e.t.Helper()
	r, err := e.Restore(context.Background(), id, n)
	if err != nil {
		e.t.Fatal(err)
	}
	return r
}

func writeFile(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

// besides are the files that Restore wrote beside others and left in dir.
func besides(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), tempPrefix) {
			out = append(out, e.Name())
		}
	}
	return out
}

func (e *env) swapRows() int {
	e.t.Helper()
	var n int
	if err := e.db.QueryRow(`SELECT count(*) FROM artifact_swaps`).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func TestSaveKeepsVersions(t *testing.T) {
	e := setup(t)
	page := e.file("s-lead/p.html", "one")
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	if a.Saved || a.Versioned() || len(a.Versions) != 0 {
		t.Fatalf("before a save: %+v", a)
	}
	e.endTurn("s-lead") // not saved: no versions
	if got := e.history(a.ID); got != "" {
		t.Errorf("an artifact that was never saved has versions %q", got)
	}
	a = e.save(a.ID)
	if !a.Saved || e.history(a.ID) != "*1:s-lead" || e.kept(a.ID, 1, 0) != "one" {
		t.Fatalf("the first save: %+v, versions %q", a, e.history(a.ID))
	}
	e.save(a.ID)
	if got := e.history(a.ID); got != "*1:s-lead" {
		t.Errorf("saving the same again made a version: %q", got)
	}
	writeFile(t, page, "two")
	e.save(a.ID)
	if got := e.history(a.ID); got != "1:s-lead *2:s-lead" || e.kept(a.ID, 2, 0) != "two" {
		t.Errorf("saving a change: %q", got)
	}
	p, _ := e.KeptFile(a.ID, 2, 0)
	if fi, err := os.Stat(p); err != nil || fi.Mode().Perm() != 0o444 {
		t.Errorf("a kept file is %v, %v", fi.Mode(), err)
	}
	if err := os.WriteFile(p, []byte("changed"), 0o600); err == nil {
		t.Error("a kept file could be written")
	}
	if err := os.WriteFile(filepath.Join(filepath.Dir(p), "more"), nil, 0o600); err == nil {
		t.Error("a version's folder could be written in")
	}
	e.reopen()
	if got := e.history(a.ID); got != "1:s-lead *2:s-lead" {
		t.Errorf("after a restart: %q", got)
	}
}

func TestTurnEndsKeepVersions(t *testing.T) {
	e := setup(t)
	page := e.file("s-lead/p.html", "one")
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)

	e.turn("s-lead")
	writeFile(t, page, "two")
	e.Edited("s-lead", page)
	e.endTurn("s-lead")
	e.turn("s-lead")
	e.endTurn("s-lead") // nothing changed
	// A script in the turn: no edit call named the file.
	e.turn("s-lead")
	writeFile(t, page, "three")
	e.endTurn("s-lead")
	// A change before the turn began: by nobody.
	writeFile(t, page, "four")
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(page, old, old); err != nil {
		t.Fatal(err)
	}
	e.turn("s-lead")
	e.endTurn("s-lead")
	// A thread that does not link it ends a turn: it is not that one's.
	writeFile(t, page, "five")
	e.turn("s-other")
	e.endTurn("s-other")
	if got := e.history(a.ID); got != "1:s-lead 2:s-lead 3:s-lead *4:" {
		t.Errorf("versions %q", got)
	}
	for n, want := range map[int]string{2: "two", 3: "three", 4: "four"} {
		if got := e.kept(a.ID, n, 0); got != want {
			t.Errorf("version %d holds %q, want %q", n, got, want)
		}
	}
}

// Two threads edit the same file: what one changed while it is in a turn is left to its end.
func TestTurnEndOfAnotherThread(t *testing.T) {
	e := setup(t)
	page := e.file("s-lead/p.html", "one")
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.attach("s-other", Attachment{Files: []string{page}})
	e.save(a.ID)
	e.turn("s-lead")
	e.turn("s-other")
	writeFile(t, page, "the other's")
	e.Edited("s-other", page)
	e.endTurn("s-lead")
	if got := e.history(a.ID); got != "*1:s-other" { // the last that attached it made the first
		t.Errorf("the lead's turn end kept the other's edit: %q", got)
	}
	e.endTurn("s-other")
	if got := e.history(a.ID); got != "1:s-other *2:s-other" {
		t.Errorf("the other's turn end: %q", got)
	}

	// A save in the middle of a turn: by the thread whose edit it is, not the last that linked it.
	e.turn("s-lead")
	writeFile(t, page, "the lead's")
	e.Edited("s-lead", page)
	e.save(a.ID)
	e.endTurn("s-lead")
	if got := e.history(a.ID); got != "1:s-other 2:s-other *3:s-lead" {
		t.Errorf("a save in the lead's turn: %q", got)
	}
}

func TestTenVersionsAndTheCurrent(t *testing.T) {
	e := setup(t)
	page := e.file("s-lead/p.html", "1")
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	next := func(text string) {
		e.turn("s-lead")
		writeFile(t, page, text)
		e.Edited("s-lead", page)
		e.endTurn("s-lead")
	}
	for i := 2; i <= 5; i++ {
		next(strconv.Itoa(i))
	}
	e.restore(a.ID, 3)
	for i := 6; i <= 16; i++ {
		next(strconv.Itoa(i))
	}
	if got := e.numbers(a.ID); got != "[7 8 9 10 11 12 13 14 15 16] current 16" {
		t.Errorf("versions %s", got)
	}
	e.restore(a.ID, 8)
	next("17")
	next("18")
	if got := e.numbers(a.ID); got != "[9 10 11 12 13 14 15 16 17 18] current 18" {
		t.Errorf("versions %s: a number was given twice, or the current one went", got)
	}
	if _, err := os.Stat(e.versionDir(a.ID, 7)); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("a dropped version is still on disk: %v", err)
	}
	if _, err := e.Restore(context.Background(), a.ID, 2); !errors.Is(err, ErrNotFound) || !strings.Contains(err.Error(), "it has 9, 10,") {
		t.Errorf("going back to a dropped version: %v", err)
	}
}

func TestRestore(t *testing.T) {
	e := setup(t)
	page := e.file("s-lead/p.html", "<title>One</title>")
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.attach("s-other", Attachment{Files: []string{page}})
	e.save(a.ID)
	writeFile(t, page, "<title>Two</title>")
	e.save(a.ID)
	if err := os.Chmod(page, 0o640|fs.ModeSetgid); err != nil {
		t.Fatal(err)
	}
	r := e.restore(a.ID, 1)
	fi, _ := os.Stat(page)
	if read(t, page) != "<title>One</title>" || len(r.Kept) != 0 || r.Artifact.Current != 1 || r.Artifact.Title() != "One" {
		t.Errorf("back to 1: %q, %+v", read(t, page), r)
	}
	if fi.Mode().Perm() != 0o640 || fi.Mode()&fs.ModeSetgid == 0 {
		t.Errorf("the file is %v, not as it was", fi.Mode())
	}
	// What nobody kept yet is kept first.
	writeFile(t, page, "unsaved")
	e.turn("s-other")
	r = e.restore(a.ID, 2)
	if read(t, page) != "<title>Two</title>" || fmt.Sprint(r.Kept) != "[3]" || e.kept(a.ID, 3, 0) != "unsaved" || fmt.Sprint(r.Working) != "[s-other]" {
		t.Errorf("back to 2: %q, %+v", read(t, page), r)
	}
	if got := e.history(a.ID); got != "1:s-other *2:s-other 3:" {
		t.Errorf("versions %q", got)
	}
	if b := besides(t, filepath.Dir(page)); len(b) != 0 || e.swapRows() != 0 {
		t.Errorf("left %v and %d rows", b, e.swapRows())
	}
	// The next edit is a new version, and current.
	e.turn("s-lead")
	writeFile(t, page, "on from 2")
	e.Edited("s-lead", page)
	e.endTurn("s-lead")
	if got := e.history(a.ID); got != "1:s-other 2:s-other 3: *4:s-lead" {
		t.Errorf("an edit after going back: %q", got)
	}
}

// A write that lands between the look at the file and the swap is kept.
func TestRestoreKeepsAWriteThatCameBetween(t *testing.T) {
	e := setup(t)
	page := e.file("s-lead/p.html", "one")
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	writeFile(t, page, "two")
	e.save(a.ID)
	e.Store.stopAt = func(step string) bool {
		if step == "staged" {
			writeFile(t, page, "late")
		}
		return false
	}
	r := e.restore(a.ID, 1)
	if read(t, page) != "one" || fmt.Sprint(r.Kept) != "[3]" || e.kept(a.ID, 3, 0) != "late" || r.Artifact.Current != 1 {
		t.Errorf("%q, %+v, versions %q", read(t, page), r, e.history(a.ID))
	}
	if b := besides(t, filepath.Dir(page)); len(b) != 0 || e.swapRows() != 0 {
		t.Errorf("left %v and %d rows", b, e.swapRows())
	}
}

// A stop half way, as a kill would leave it: the next start keeps what the file beside holds if it
// is new, and removes it.
func TestRestoreStoppedHalfWay(t *testing.T) {
	for _, tt := range []struct {
		step, late string
		file       string
		history    string
	}{
		{step: "staged", file: "two", history: "1:s-lead *2:s-lead"},
		{step: "swapped", file: "one", history: "*1:s-lead 2:s-lead"},
		{step: "swapped", late: "late", file: "one", history: "*1:s-lead 2:s-lead 3:"},
	} {
		t.Run(tt.step+tt.late, func(t *testing.T) {
			e := setup(t)
			page := e.file("s-lead/p.html", "one")
			a := e.attach("s-lead", Attachment{Files: []string{page}})
			e.save(a.ID)
			writeFile(t, page, "two")
			e.save(a.ID)
			e.Store.stopAt = func(step string) bool {
				if step == "staged" && tt.late != "" {
					writeFile(t, page, tt.late)
				}
				return step == tt.step
			}
			if _, err := e.Restore(context.Background(), a.ID, 1); !errors.Is(err, errStopped) {
				t.Fatal(err)
			}
			if b := besides(t, filepath.Dir(page)); len(b) != 1 || e.swapRows() != 1 {
				t.Fatalf("a stop left %v and %d rows", b, e.swapRows())
			}
			e.open(bus.New())
			if got := e.history(a.ID); read(t, page) != tt.file || got != tt.history {
				t.Errorf("after the start the file is %q, versions %q", read(t, page), got)
			}
			if tt.late != "" && e.kept(a.ID, 3, 0) != tt.late {
				t.Errorf("version 3 is %q", e.kept(a.ID, 3, 0))
			}
			if b := besides(t, filepath.Dir(page)); len(b) != 0 || e.swapRows() != 0 {
				t.Errorf("the start left %v and %d rows", b, e.swapRows())
			}
		})
	}
}

// Going back on a volume that cannot swap two files (HFS+, many network volumes) does all of it
// with renames.
func TestRestoreByRenames(t *testing.T) {
	renamesOnly = true
	t.Cleanup(func() { renamesOnly = false })
	for name, test := range map[string]func(*testing.T){
		"Restore": TestRestore, "KeepsAWriteThatCameBetween": TestRestoreKeepsAWriteThatCameBetween,
		"StoppedHalfWay": TestRestoreStoppedHalfWay, "Refuses": TestRestoreRefuses,
		"ImagesWithOneGone": TestImagesWithOneGone, "LargeFile": TestLargeFile, "SavedFileGone": TestSavedFileGone,
		"TheOldest": TestRestoreTheOldest, "FailsKeepingWhatIsBeside": TestRestoreFailsKeepingWhatIsBeside,
	} {
		t.Run(name, test)
	}
}

// A stop between the renames: what the file held is put back if nothing took its place, else kept.
func TestStoppedBetweenRenames(t *testing.T) {
	for _, tt := range []struct {
		name    string
		renames int
		late    string
		file    string
		history string
	}{
		{name: "moved aside", renames: 1, file: "two", history: "1:s-lead *2:s-lead"},
		{name: "in place", renames: 2, file: "one", history: "*1:s-lead 2:s-lead"},
		{name: "in place, with a write that came", renames: 2, late: "late", file: "one", history: "*1:s-lead 2:s-lead 3:"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := setup(t)
			page := e.file("s-lead/p.html", "one")
			a := e.attach("s-lead", Attachment{Files: []string{page}})
			e.save(a.ID)
			writeFile(t, page, "two")
			e.save(a.ID)
			e.Store.stopAt = func(step string) bool { return step == "staged" }
			if _, err := e.Restore(context.Background(), a.ID, 1); !errors.Is(err, errStopped) {
				t.Fatal(err)
			}
			b := besides(t, filepath.Dir(page))
			if len(b) != 1 {
				t.Fatalf("staged %v", b)
			}
			staged := filepath.Join(filepath.Dir(page), b[0])
			// As swapByRenames leaves it after that many renames.
			if err := os.Rename(page, staged+asideSuffix); err != nil {
				t.Fatal(err)
			}
			if tt.renames == 2 {
				if err := os.Rename(staged, page); err != nil {
					t.Fatal(err)
				}
			}
			if tt.late != "" {
				writeFile(t, staged+asideSuffix, tt.late)
			}
			e.open(bus.New())
			if got := e.history(a.ID); read(t, page) != tt.file || got != tt.history {
				t.Errorf("after the start the file is %q, versions %q", read(t, page), got)
			}
			if tt.late != "" && e.kept(a.ID, 3, 0) != tt.late {
				t.Errorf("version 3 is %q", e.kept(a.ID, 3, 0))
			}
			if b := besides(t, filepath.Dir(page)); len(b) != 0 || e.swapRows() != 0 {
				t.Errorf("the start left %v and %d rows", b, e.swapRows())
			}
		})
	}
}

// Going back to the oldest of the versions kept: the versions that are made on the way do not push
// it out, nor the one that is current.
func TestRestoreTheOldest(t *testing.T) {
	for _, tt := range []struct {
		name string
		// unkept is written before, between in between the look and the swap.
		unkept, between string
		// stop stops it after the swap, for the next start to finish.
		stop     bool
		versions string
		kept     map[int]string
	}{
		{name: "with what no version has", unkept: "x",
			versions: "[1 2 3 4 5 6 7 8 9 10 11] current 1", kept: map[int]string{11: "x"}},
		{name: "with a write that came between", between: "late",
			versions: "[1 2 3 4 5 6 7 8 9 10 11] current 1", kept: map[int]string{11: "late"}},
		{name: "with both", unkept: "x", between: "late",
			versions: "[1 3 4 5 6 7 8 9 10 11 12] current 1", kept: map[int]string{11: "x", 12: "late"}},
		{name: "stopped, with a write that came between", between: "late", stop: true,
			versions: "[1 2 3 4 5 6 7 8 9 10 11] current 1", kept: map[int]string{11: "late"}},
		{name: "stopped, with both", unkept: "x", between: "late", stop: true,
			versions: "[1 3 4 5 6 7 8 9 10 11 12] current 1", kept: map[int]string{11: "x", 12: "late"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e, a, page := savedTen(t)
			if tt.unkept != "" {
				writeFile(t, page, tt.unkept)
			}
			e.Store.stopAt = func(step string) bool {
				if step == "staged" && tt.between != "" {
					writeFile(t, page, tt.between)
				}
				return tt.stop && step == "swapped"
			}
			_, err := e.Restore(context.Background(), a.ID, 1)
			if tt.stop && errors.Is(err, errStopped) {
				e.open(bus.New())
			} else if err != nil {
				t.Fatal(err)
			}
			if got := e.numbers(a.ID); read(t, page) != "1" || got != tt.versions {
				t.Errorf("the file is %q, versions %s", read(t, page), got)
			}
			for n, text := range tt.kept {
				if got := e.kept(a.ID, n, 0); got != text {
					t.Errorf("version %d is %q, want %q", n, got, text)
				}
			}
			if b := besides(t, filepath.Dir(page)); len(b) != 0 || e.swapRows() != 0 {
				t.Errorf("left %v and %d rows", b, e.swapRows())
			}
		})
	}
}

// The version that was current stays when another is put back, so that one can go back to it,
// until the next version is made.
func TestTheVersionThatWasCurrent(t *testing.T) {
	e, a, page := savedTen(t)
	writeFile(t, page, "x")
	e.restore(a.ID, 1) // x is 11: 1 is current, and older than the ten newest
	e.restore(a.ID, 5)
	if got := e.numbers(a.ID); got != "[1 2 3 4 5 6 7 8 9 10 11] current 5" {
		t.Errorf("after going on to 5: %s", got)
	}
	e.restore(a.ID, 1)
	e.restore(a.ID, 5)
	e.turn("s-lead")
	writeFile(t, page, "12")
	e.Edited("s-lead", page)
	e.endTurn("s-lead")
	if got := e.numbers(a.ID); got != "[3 4 5 6 7 8 9 10 11 12] current 12" {
		t.Errorf("after the next version: %s", got)
	}
}

// A Restore that fails half way leaves each file beside that may hold what a file held, and the
// row, and the next start keeps what they hold. A file beside that holds the version goes at once.
func TestRestoreFailsKeepingWhatIsBeside(t *testing.T) {
	eio := &os.PathError{Op: "rename", Path: "beside", Err: syscall.EIO}
	for _, tt := range []struct {
		name string
		// fail makes Restore fail, in the folder of 1.png and 2.png, which hold a2 and b2, and
		// were a1 and b1 in version 1.
		fail func(t *testing.T, e *env, dir string)
		// fix is done before the next start.
		fix func(t *testing.T, dir string)
		// stays is whether something stays beside until then.
		stays bool
		// files and history are after that start, kept is version 3.
		files, history, kept string
	}{
		{name: "a swap that fails, and nothing else", fail: func(t *testing.T, e *env, dir string) {
			e.Store.failAt = func(step string) error {
				if step == "swap 1" {
					return eio
				}
				return nil
			}
		}, files: "a2 b2", history: "1:s-lead *2:s-lead"},
		{name: "what came out cannot be read", fail: func(t *testing.T, e *env, dir string) {
			e.Store.stopAt = func(step string) bool {
				switch step {
				case "staged":
					writeFile(t, filepath.Join(dir, "2.png"), "late")
				case "swapped":
					if err := os.Chmod(besideWith(t, dir, "a2"), 0); err != nil {
						t.Fatal(err)
					}
				}
				return false
			}
		}, fix: func(t *testing.T, dir string) {
			for _, b := range besides(t, dir) {
				_ = os.Chmod(filepath.Join(dir, b), 0o600)
			}
		}, stays: true, files: "a1 b1", history: "*1:s-lead 2:s-lead 3:", kept: "a1 late"},
		{name: "a swap back that fails", fail: func(t *testing.T, e *env, dir string) {
			e.Store.stopAt = func(step string) bool {
				if step == "staged" {
					writeFile(t, filepath.Join(dir, "1.png"), "late")
				}
				return false
			}
			e.Store.failAt = func(step string) error {
				if step == "swap 1" || step == "swap back 0" {
					return eio
				}
				return nil
			}
		}, stays: true, files: "a1 b2", history: "1:s-lead *2:s-lead 3:", kept: "late b2"},
		{name: "a write between a swap and its swap back", fail: func(t *testing.T, e *env, dir string) {
			e.Store.failAt = func(step string) error {
				switch step {
				case "swap 1":
					return eio
				case "swap back 0":
					writeFile(t, filepath.Join(dir, "1.png"), "between")
				}
				return nil
			}
		}, stays: true, files: "a2 b2", history: "1:s-lead *2:s-lead 3:", kept: "between b2"},
		{name: "a swap by renames cut short", fail: func(t *testing.T, e *env, dir string) {
			e.Store.stopAt = func(step string) bool {
				if step == "staged" {
					writeFile(t, filepath.Join(dir, "1.png"), "late")
				}
				return false
			}
			e.Store.failAt = func(step string) error {
				if step != "swap 0" {
					return nil
				}
				// As swapByRenames leaves it when its last rename fails.
				staged, page := besideWith(t, dir, "a1"), filepath.Join(dir, "1.png")
				if err := os.Rename(page, staged+asideSuffix); err != nil {
					t.Fatal(err)
				}
				if err := os.Rename(staged, page); err != nil {
					t.Fatal(err)
				}
				return eio
			}
		}, stays: true, files: "a1 b2", history: "1:s-lead *2:s-lead 3:", kept: "late b2"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := setup(t)
			one, two := e.file("s-lead/1.png", "a1"), e.file("s-lead/2.png", "b1")
			dir := filepath.Dir(one)
			a := e.attach("s-lead", Attachment{Files: []string{one, two}})
			e.save(a.ID)
			writeFile(t, one, "a2")
			writeFile(t, two, "b2")
			e.save(a.ID)
			tt.fail(t, e, dir)
			_, err := e.Restore(context.Background(), a.ID, 1)
			if err == nil {
				t.Fatal("it did not fail")
			}
			rows := 0
			if tt.stays {
				rows = 1
			}
			if b := besides(t, dir); len(b) > 0 != tt.stays || e.swapRows() != rows {
				t.Fatalf("beside %v, %d rows, after %v", b, e.swapRows(), err)
			}
			if tt.stays && !strings.Contains(err.Error(), "until the next start keeps it") {
				t.Errorf("the error does not say where it is: %v", err)
			}
			if tt.fix != nil {
				tt.fix(t, dir)
			}
			e.open(bus.New())
			if got := read(t, one) + " " + read(t, two); got != tt.files {
				t.Errorf("the files hold %q, want %q", got, tt.files)
			}
			if got := e.history(a.ID); got != tt.history {
				t.Errorf("versions %q, want %q", got, tt.history)
			}
			if tt.kept != "" {
				if got := e.kept(a.ID, 3, 0) + " " + e.kept(a.ID, 3, 1); got != tt.kept {
					t.Errorf("version 3 is %q, want %q", got, tt.kept)
				}
			}
			if b := besides(t, dir); len(b) != 0 || e.swapRows() != 0 {
				t.Errorf("the start left %v and %d rows", b, e.swapRows())
			}
		})
	}
}

// What Restore refuses changes nothing: no file, no version, nothing left beside.
func TestRestoreRefuses(t *testing.T) {
	for _, tt := range []struct {
		name string
		do   func(t *testing.T, e *env, page string, a *Artifact)
		want string
	}{
		{"a link where the file was", func(t *testing.T, e *env, page string, _ *Artifact) {
			secret := e.file("secret.txt", "secret")
			_ = os.Remove(page)
			if err := os.Symlink(secret, page); err != nil {
				t.Fatal(err)
			}
		}, "is a link now"},
		{"a link where its folder was", func(t *testing.T, e *env, page string, _ *Artifact) {
			dir := filepath.Dir(page)
			if err := os.Rename(dir, dir+"-moved"); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(dir+"-moved", dir); err != nil {
				t.Fatal(err)
			}
		}, "is a link now"},
		{"a file that may not be written", func(t *testing.T, _ *env, page string, _ *Artifact) {
			if err := os.Chmod(page, 0o444); err != nil {
				t.Fatal(err)
			}
		}, "read-only"},
		{"a version that was changed", func(t *testing.T, e *env, _ string, a *Artifact) {
			p, _ := e.KeptFile(a.ID, 1, 0)
			_ = os.Chmod(p, 0o644)
			writeFile(t, p, "planted")
		}, "not what was kept"},
		{"a version whose file is gone", func(t *testing.T, e *env, _ string, a *Artifact) {
			p, _ := e.KeptFile(a.ID, 1, 0)
			_ = os.Chmod(filepath.Dir(p), 0o755)
			_ = os.Remove(p)
		}, "cannot be read"},
		{"a version whose file is a link", func(t *testing.T, e *env, _ string, a *Artifact) {
			p, _ := e.KeptFile(a.ID, 1, 0)
			_ = os.Chmod(filepath.Dir(p), 0o755)
			_ = os.Remove(p)
			_ = os.Symlink(e.file("secret.txt", "one"), p)
		}, "cannot be read"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			e := setup(t)
			page := e.file("s-lead/p.html", "one")
			a := e.attach("s-lead", Attachment{Files: []string{page}})
			e.save(a.ID)
			writeFile(t, page, "two")
			e.save(a.ID)
			tt.do(t, e, page, a)
			before, _ := os.ReadFile(page)
			_, err := e.Restore(context.Background(), a.ID, 1)
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("got %v, want %q", err, tt.want)
			}
			if after, _ := os.ReadFile(page); string(after) != string(before) {
				t.Errorf("the file was %q and is %q", before, after)
			}
			if got := e.history(a.ID); got != "1:s-lead *2:s-lead" {
				t.Errorf("versions %q", got)
			}
			// Nor is a changed version shown as one.
			if _, err := e.KeptFile(a.ID, 1, 0); strings.HasPrefix(tt.name, "a version ") && !errors.Is(err, ErrTampered) {
				t.Errorf("KeptFile gave %v, want ErrTampered", err)
			}
			if b := besides(t, filepath.Dir(page)); len(b) != 0 || e.swapRows() != 0 {
				t.Errorf("left %v and %d rows", b, e.swapRows())
			}
			if fi, err := os.Lstat(filepath.Join(e.root, "secret.txt")); err == nil && read(t, filepath.Join(e.root, "secret.txt")) != "secret" && tt.name == "a link where the file was" {
				t.Errorf("what the link leads to was written: %v", fi.Mode())
			}
		})
	}
}

// A file that became a link is never read: no version has what it leads to.
func TestLinkIsNotRead(t *testing.T) {
	e := setup(t)
	page := e.file("s-lead/p.html", "one")
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	secret := e.file("elsewhere/key.pem", "secret")
	_ = os.Remove(page)
	if err := os.Symlink(secret, page); err != nil {
		t.Fatal(err)
	}
	e.turn("s-lead")
	e.endTurn("s-lead")
	if _, err := e.Save(context.Background(), a.ID, true); err == nil || !strings.Contains(err.Error(), "is a link now") {
		t.Errorf("a save through a link: %v", err)
	}
	if got := e.history(a.ID); got != "*1:s-lead" {
		t.Errorf("versions %q", got)
	}
	_ = filepath.WalkDir(e.versions, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && read(t, p) == "secret" {
			t.Errorf("%s has what the link leads to", p)
		}
		return nil
	})
}

// A kept version is no file that a thread may attach, and so edit through Code Foundry.
func TestKeptVersionIsNoArtifact(t *testing.T) {
	e := setup(t)
	a := e.attach("s-lead", Attachment{Files: []string{e.file("s-lead/p.html", "one")}})
	e.save(a.ID)
	kept, err := e.KeptFile(a.ID, 1, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, _, err = e.Attach(context.Background(), "s-lead", Attached, Attachment{Files: []string{kept}})
	if !errors.Is(err, ErrInvalidArgument) || !strings.Contains(err.Error(), "a version that Code Foundry keeps") {
		t.Errorf("attach of a kept version: %v", err)
	}
}

// Images are kept together; one that is gone is noted, and going back writes the others and
// leaves it as it is.
func TestImagesWithOneGone(t *testing.T) {
	e := setup(t)
	one, two := e.file("s-lead/1.png", "a1"), e.file("s-lead/2.png", "b1")
	a := e.attach("s-lead", Attachment{Files: []string{one, two}})
	e.save(a.ID)
	writeFile(t, one, "a2")
	if err := os.Remove(two); err != nil {
		t.Fatal(err)
	}
	e.turn("s-lead")
	e.endTurn("s-lead")
	a, _ = e.Get(a.ID)
	if v := a.Version(2); v == nil || !v.Files[1].Missing() || e.kept(a.ID, 2, 0) != "a2" {
		t.Fatalf("version 2 is %+v", v)
	}
	r := e.restore(a.ID, 1)
	if read(t, one) != "a1" || read(t, two) != "b1" || len(r.Left) != 0 {
		t.Errorf("back to 1: %q %q, %+v", read(t, one), read(t, two), r)
	}
	r = e.restore(a.ID, 2)
	if read(t, one) != "a2" || read(t, two) != "b1" || fmt.Sprint(r.Left) != fmt.Sprint([]string{two}) {
		t.Errorf("back to 2: %q %q, %+v", read(t, one), read(t, two), r)
	}
}

// A large file costs a clone, not a copy, where the volume can.
func TestLargeFile(t *testing.T) {
	e := setup(t)
	page := e.file("s-lead/big.html", "")
	if err := os.Truncate(page, 64<<20); err != nil {
		t.Fatal(err)
	}
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	writeFile(t, page, "small")
	e.save(a.ID)
	e.restore(a.ID, 1)
	if fi, err := os.Stat(page); err != nil || fi.Size() != 64<<20 {
		t.Errorf("back to the large one: %v, %v", fi, err)
	}
}

func TestSavedOutlivesItsThreads(t *testing.T) {
	e := setup(t)
	lead := e.newThread("")
	worker := e.newThread(lead)
	page := e.file(worker+"/p.html", "one")
	a := e.attach(worker, Attachment{Files: []string{page}})
	e.save(a.ID)
	if got := e.DeletedWith([]string{lead, worker}); len(got) != 0 {
		t.Errorf("removing the thread would delete %v", got)
	}
	e.remove(worker)
	e.remove(lead)
	a, err := e.Get(a.ID)
	if err != nil || !a.Listed() || len(a.Threads()) != 0 || read(t, page) != "one" {
		t.Fatalf("a saved artifact went with its threads: %+v, %v", a, err)
	}
	e.reopen()
	if _, err := os.Stat(page); err != nil {
		t.Errorf("its file went at the start: %v", err)
	}
	// Taken out of the library, it goes, and its versions and folder with it.
	if _, err := e.Save(context.Background(), a.ID, false); err != nil {
		t.Fatal(err)
	}
	if _, err := e.Get(a.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("still there: %v", err)
	}
	for _, p := range []string{e.keepDir(a.ID), filepath.Dir(page)} {
		if _, err := os.Stat(p); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("%s is still there: %v", p, err)
		}
	}
}

// The file of a saved artifact that is gone: written back in the artifacts folder, left gone in a
// folder that is there, and moved to the artifacts folder when its checkout is gone.
func TestSavedFileGone(t *testing.T) {
	e := setup(t)
	checkout, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	inRoot := e.file("s-lead/p.html", "page")
	inCheckout := filepath.Join(checkout, "docs", "plan.md")
	_ = os.MkdirAll(filepath.Dir(inCheckout), 0o700)
	writeFile(t, inCheckout, "# Plan")
	stays := filepath.Join(checkout, "notes.md")
	writeFile(t, stays, "# Notes")
	ids := map[string]string{}
	for _, p := range []string{inRoot, inCheckout, stays} {
		a := e.attach("s-lead", Attachment{Files: []string{p}})
		e.save(a.ID)
		ids[p] = a.ID
	}
	_ = os.Remove(inRoot)
	_ = os.Remove(stays)
	writeFile(t, inCheckout, "# Plan, later")
	e.CheckoutRemoving(checkout)
	if got := e.history(ids[inCheckout]); got != "1:s-lead *2:" {
		t.Errorf("before the checkout went: %q", got)
	}
	if err := os.RemoveAll(filepath.Join(checkout, "docs")); err != nil {
		t.Fatal(err)
	}
	e.CheckFiles(context.Background())
	if read(t, inRoot) != "page" {
		t.Error("the page in the artifacts folder was not written back")
	}
	if _, err := os.Stat(stays); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("a file in the user's folder was written back: %v", err)
	}
	moved, _ := e.Get(ids[inCheckout])
	want := filepath.Join(e.root, moved.ID, "plan.md")
	if moved.File() != want || read(t, want) != "# Plan, later" {
		t.Errorf("the document of a gone checkout is %s", moved.File())
	}
	// It goes on from there.
	r := e.restore(moved.ID, 1)
	if read(t, want) != "# Plan" || r.Artifact.Current != 1 {
		t.Errorf("going back after the move: %q", read(t, want))
	}
	// Deleting it deletes its folder, and leaves a file in a checkout.
	gone, err := e.Delete(context.Background(), moved.ID)
	if err != nil || fmt.Sprint(gone.Files) != fmt.Sprint([]string{want}) {
		t.Errorf("deleted %+v, %v", gone, err)
	}
	if _, err := os.Stat(filepath.Dir(want)); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("its folder stays: %v", err)
	}
	writeFile(t, stays, "# Notes again")
	left, err := e.Delete(context.Background(), ids[stays])
	if err != nil || fmt.Sprint(left.Left) != fmt.Sprint([]string{stays}) || read(t, stays) != "# Notes again" {
		t.Errorf("deleting one in a checkout: %+v, %v", left, err)
	}
	if _, err := os.Stat(e.keepDir(ids[stays])); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("its versions stay: %v", err)
	}
}

// The folder of its own that a saved artifact got when its checkout went goes with it, however it
// goes.
func TestOwnFolderGoesWithIt(t *testing.T) {
	for _, how := range []string{"taken out of the library", "with its last thread"} {
		t.Run(how, func(t *testing.T) {
			e := setup(t)
			checkout, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			doc := filepath.Join(checkout, "docs", "plan.md")
			_ = os.MkdirAll(filepath.Dir(doc), 0o700)
			writeFile(t, doc, "# Plan")
			a := e.attach("s-other", Attachment{Files: []string{doc}})
			e.save(a.ID)
			if err := os.RemoveAll(filepath.Join(checkout, "docs")); err != nil {
				t.Fatal(err)
			}
			e.CheckFiles(context.Background())
			own := filepath.Join(e.root, a.ID)
			if moved, _ := e.Get(a.ID); filepath.Dir(moved.File()) != own {
				t.Fatalf("written back to %s", moved.File())
			}
			if how == "taken out of the library" {
				e.remove("s-other") // saved, it stays
			}
			if _, err := e.Save(context.Background(), a.ID, false); err != nil {
				t.Fatal(err)
			}
			if how == "with its last thread" {
				if got := e.DeletedWith([]string{"s-other"}); fmt.Sprint(got) != fmt.Sprint([]string{filepath.Join(own, "plan.md")}) {
					t.Errorf("removing its thread deletes %v", got)
				}
				e.remove("s-other")
			}
			if _, err := os.Stat(own); !errors.Is(err, fs.ErrNotExist) || e.Snapshot().Get(a.ID) != nil {
				t.Errorf("its folder stays: %v", err)
			}
		})
	}
	// Unless another artifact is in it: a page can load what is beside it.
	e := setup(t)
	doc := e.file("checkout/plan.md", "# Plan")
	a := e.attach("s-other", Attachment{Files: []string{doc}})
	e.save(a.ID)
	if err := os.RemoveAll(filepath.Dir(doc)); err != nil {
		t.Fatal(err)
	}
	e.CheckFiles(context.Background())
	more := e.attach("s-lead", Attachment{Files: []string{e.file(a.ID+"/more.html", "more")}})
	if _, err := e.Delete(context.Background(), a.ID); err != nil {
		t.Fatal(err)
	}
	if read(t, more.File()) != "more" {
		t.Error("another artifact's file in it went")
	}
}

// What a stop left in the versions folder goes at the next start. What has no name that the store
// gives stays.
func TestSweepVersions(t *testing.T) {
	e := setup(t)
	page := e.file("s-lead/p.html", "one")
	a := e.attach("s-lead", Attachment{Files: []string{page}})
	e.save(a.ID)
	for _, p := range []string{filepath.Join(e.keepDir(a.ID), ".new-123", "0"), filepath.Join(e.keepDir(a.ID), "7", "0"), filepath.Join(e.versions, "a-000000000000", "1"),
		filepath.Join(e.versions, "a-b-testing", "1"), filepath.Join(e.keepDir(a.ID), "notes")} {
		if err := os.MkdirAll(p, 0o700); err != nil {
			t.Fatal(err)
		}
		_ = os.Chmod(p, 0o500)
	}
	e.reopen()
	var left []string
	for _, dir := range []string{e.versions, e.keepDir(a.ID)} {
		entries, _ := os.ReadDir(dir)
		for _, d := range entries {
			left = append(left, d.Name())
		}
	}
	want := []string{a.ID, "a-b-testing", "1", "notes"}
	slices.Sort(left)
	slices.Sort(want)
	if !slices.Equal(left, want) {
		t.Errorf("left %v, want %v", left, want)
	}
}
