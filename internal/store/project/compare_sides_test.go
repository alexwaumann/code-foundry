package project

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
)

// settled is a Compare that no file was written shortly before, as after a test's own writes.
func (f compareFixture) settled(t *testing.T, base, head DiffSource, paths ...string) WorktreeCompare {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		c, err := f.h.store.Compare(t.Context(), CompareRequest{ProjectID: f.id, Path: f.path, Base: base, Head: head, Paths: paths})
		if err != nil {
			t.Fatal(err)
		}
		if !slices.ContainsFunc(c.Files, func(x CompareChange) bool {
			return strings.HasSuffix(x.BaseRevision, unsettled) || strings.HasSuffix(x.HeadRevision, unsettled)
		}) {
			return c
		}
		if time.Now().After(end) {
			t.Fatalf("never settles: %+v", c.Files)
		}
	}
}

func (f compareFixture) source(t *testing.T, s DiffSource, file string) FileVersion {
	t.Helper()
	v, err := f.h.store.ReadSource(t.Context(), SourceFileRequest{ProjectID: f.id, Path: f.path, Source: s, File: file})
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// A side has the same revision in the list and when it is read, whatever the sources and the
// kind of change. Otherwise a page is told for ever that the file changed. And its list is
// CompareWorktree's.
func TestCompareRevisionsMatchTheSides(t *testing.T) {
	f := newCompareFixture(t)
	lib := filepath.Join(f.base, "lib")
	git(t, f.base, "init", "-q", "-b", "main", lib)
	git(t, lib, "commit", "-q", "--allow-empty", "-m", "one")
	git(t, f.path, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", lib, "lib")
	git(t, filepath.Join(f.path, "lib"), "commit", "-q", "--allow-empty", "-m", "two")
	git(t, f.base, "init", "-q", filepath.Join(f.path, "embedded"))
	writeFile(t, filepath.Join(f.path, "intended.txt"), "i\n")
	git(t, f.path, "add", "-N", "intended.txt")
	git(t, f.path, "rm", "-q", "--cached", "README.md") // still on disk
	link(t, "keep.txt", filepath.Join(f.path, "link"))
	if err := os.Remove(filepath.Join(f.path, "sub", "x.txt")); err != nil {
		t.Fatal(err)
	}
	link(t, "../keep.txt", filepath.Join(f.path, "sub", "x.txt")) // a file that became a link

	check := func(t *testing.T, sources map[string]DiffSource) {
		for bn, base := range sources {
			for hn, head := range sources {
				t.Run(bn+" to "+hn, func(t *testing.T) {
					c := f.settled(t, base, head)
					listed := f.compare(t, base, head)
					got, want := rows(c.Files), rows(listed.Files)
					slices.Sort(got)
					slices.Sort(want)
					if !slices.Equal(got, want) {
						t.Errorf("files\n%q, CompareWorktree has\n%q", got, want)
					}
					for _, x := range c.Files {
						old := x.OldPath
						if old == "" {
							old = x.Path
						}
						if v := f.source(t, base, old); v.Revision != x.BaseRevision || v.Present != (v.Revision != "") {
							t.Errorf("base of %s: listed as %q, read as %+v", row(x), x.BaseRevision, v)
						}
						if v := f.source(t, head, x.Path); v.Revision != x.HeadRevision || v.Present != (v.Revision != "") {
							t.Errorf("head of %s: listed as %q, read as %+v", row(x), x.HeadRevision, v)
						}
						if x.BaseRevision == x.HeadRevision && !x.Submodule && x.Status != "R" && x.Status != "U" {
							t.Errorf("%s has two equal sides %q", row(x), x.BaseRevision)
						}
					}
				})
			}
		}
	}
	sources := map[string]DiffSource{"merge base": {}, "disk": sourceWorking, "index": sourceStaged, "HEAD": sourceRef("HEAD"), "main": sourceRef("main"), "nothing": sourceRef(emptyTree)}
	check(t, sources)

	t.Run("stopped rebase", func(t *testing.T) {
		f = newCompareFixture(t)
		git(t, f.path, "reset", "-q", "--hard", "HEAD")
		writeFile(t, filepath.Join(f.project, "keep.txt"), "one\nMAIN\nthree\n")
		git(t, f.project, "rm", "-q", "old-name.txt")
		git(t, f.project, "commit", "-q", "-am", "main moves")
		rebase := exec.Command("git", "rebase", "main")
		rebase.Dir = f.path
		if rebase.Run() == nil {
			t.Fatal("the rebase did not stop")
		}
		check(t, sources)
		// After the conflicts every file is in its place by path, also one that git does not track.
		writeFile(t, filepath.Join(f.path, "a-first.txt"), "new\n")
		writeFile(t, filepath.Join(f.path, "zz-last.txt"), "new\n")
		c := f.settled(t, DiffSource{}, sourceWorking)
		rest := slices.IndexFunc(c.Files, func(x CompareChange) bool { return x.Status != "U" })
		if rest < 1 || c.Files[rest].Path != "a-first.txt" || c.Files[len(c.Files)-1].Path != "zz-last.txt" ||
			!slices.IsSortedFunc(c.Files[rest:], func(a, b CompareChange) int { return strings.Compare(a.Path, b.Path) }) {
			t.Errorf("not conflicts first and then all by path: %q", rows(c.Files))
		}
	})
}

// Every later version of a side has another revision, and a file written while git compared
// has one that nothing matches.
func TestSourceRevisionsMove(t *testing.T) {
	f := newCompareFixture(t)
	stage := func() CompareChange {
		t.Helper()
		c := f.settled(t, sourceStaged, sourceWorking, "stage.txt")
		if len(c.Files) != 1 {
			t.Fatalf("files %q", rows(c.Files))
		}
		return c.Files[0]
	}
	first := stage()
	writeFile(t, filepath.Join(f.path, "stage.txt"), "staged\nAND unstaged\n") // the same size and counts
	second := stage()
	if second.HeadRevision == first.HeadRevision || second.BaseRevision != first.BaseRevision {
		t.Errorf("after an edit: %+v, was %+v", second, first)
	}
	writeFile(t, filepath.Join(f.path, "other"), "staged\nand UNstaged\n")
	if err := os.Rename(filepath.Join(f.path, "other"), filepath.Join(f.path, "stage.txt")); err != nil {
		t.Fatal(err)
	}
	if third := stage(); third.HeadRevision == second.HeadRevision {
		t.Error("a file renamed over it has the same revision")
	}

	root, err := os.OpenRoot(f.path)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if rev := statRevision(root, "stage.txt", time.Now().Add(-time.Hour)); !strings.HasSuffix(rev, unsettled) {
		t.Errorf("written after the comparison began: %q", rev)
	}
	if rev := statRevision(root, "stage.txt", time.Now().Add(time.Hour)); strings.HasSuffix(rev, unsettled) || rev == "" {
		t.Errorf("written before: %q", rev)
	}
}

// Compare has no cap, and says which source is missing.
func TestCompareWhole(t *testing.T) {
	f := newCompareFixture(t)
	for i := range 30 {
		writeFile(t, filepath.Join(f.path, fmt.Sprintf("a%02d", i)), "x\n")
	}
	c := f.settled(t, DiffSource{}, sourceWorking)
	if c.TotalFiles != len(c.Files) || c.Truncated || len(c.Files) != 36 || c.Files[0].Path != "a00" || c.Files[30].Path != "gone.txt" {
		t.Errorf("%d of %d, %q", len(c.Files), c.TotalFiles, rows(c.Files))
	}
	for _, tc := range []struct {
		name string
		req  CompareRequest
		want error
	}{
		{"no such ref", CompareRequest{ProjectID: f.id, Path: f.path, Base: sourceRef("nowhere")}, ErrNotFound},
		{"no such checkout", CompareRequest{ProjectID: f.id, Path: f.base}, ErrNotFound},
		{"an option", CompareRequest{ProjectID: f.id, Path: f.path, Base: sourceRef("--output=x")}, ErrInvalidArgument},
		{"a path outside", CompareRequest{ProjectID: f.id, Path: f.path, Paths: []string{"../x"}}, ErrInvalidArgument},
	} {
		if _, err := f.h.store.Compare(t.Context(), tc.req); !errors.Is(err, tc.want) {
			t.Errorf("%s: %v", tc.name, err)
		}
	}
	if _, err := f.h.store.ReadSource(t.Context(), SourceFileRequest{ProjectID: f.id, Path: f.path, Source: sourceRef("nowhere"), File: "keep.txt"}); !errors.Is(err, ErrNotFound) {
		t.Errorf("a side of no such ref: %v", err)
	}
}

// Every command of Compare and ReadSource is guarded, as those of the Diff tab are.
func TestCompareSidesGuarded(t *testing.T) {
	audit := &auditRunner{}
	f := newCompareFixtureWith(t, Options{Runner: audit})
	git(t, f.path, "add", "-N", "new.txt")
	ctx := context.WithValue(t.Context(), auditKey{}, true)
	for _, base := range []DiffSource{{}, sourceWorking, sourceStaged, sourceRef("HEAD")} {
		if _, err := f.h.store.Compare(ctx, CompareRequest{ProjectID: f.id, Path: f.path, Base: base, Head: sourceWorking}); err != nil {
			t.Fatal(err)
		}
		if _, err := f.h.store.ReadSource(ctx, SourceFileRequest{ProjectID: f.id, Path: f.path, Source: base, File: "stage.txt"}); err != nil {
			t.Fatal(err)
		}
	}
	audit.mu.Lock()
	defer audit.mu.Unlock()
	if audit.seen == 0 || len(audit.unguarded) != 0 {
		t.Errorf("%d commands, unguarded: %q", audit.seen, audit.unguarded)
	}
}

// The revision of a checkout moves with everything a comparison in it can show, and with
// nothing else. CheckoutChanged says so each time.
func TestCheckoutRevision(t *testing.T) {
	runner := &countingRunner{next: ExecRunner{}, n: map[string]int{}}
	f := newCompareFixtureWith(t, Options{Runner: runner, PollInterval: -1, FetchInterval: -1})
	git(t, f.path, "config", "commit.gpgsign", "false")
	heard := bus.Subscribe[CheckoutChanged](f.h.bus, 1024)
	defer heard.Close()
	// now is the revision once the store has seen what is on disk, and whether the store said
	// that it may have moved.
	now := func() (rev string, told bool) {
		t.Helper()
		f.h.fsChanged()
		f.h.settle()
		rev, err := f.h.store.CheckoutRevision(t.Context(), f.id, f.path)
		if err != nil {
			t.Fatal(err)
		}
		for {
			select {
			case e := <-heard.C():
				told = told || e.ProjectID == f.id && (e.Path == "" || e.Path == f.path)
			default:
				return rev, told
			}
		}
	}
	last, _ := now()
	sub := func(args ...string) func() { return func() { git(t, f.path, args...) } }
	write := func(dir, name, text string) func() {
		return func() { writeFile(t, filepath.Join(dir, name), text) }
	}
	for _, step := range []struct {
		name  string
		do    func()
		moves bool
	}{
		{"nothing", func() {}, false},
		{"an edit of a modified file that leaves its counts", write(f.path, "stage.txt", "staged\nAND unstaged\n"), true},
		{"an edit of an untracked file", write(f.path, "new.txt", "n1\nN2\n"), true},
		{"a new file", write(f.path, "third.txt", "3\n"), true},
		{"one staged", sub("add", "stage.txt"), true},
		{"and edited on", write(f.path, "stage.txt", "staged\nAND unstaged\nmore\n"), true},
		{"a second hunk of it staged", sub("add", "stage.txt"), true},
		{"git status in a terminal", sub("status"), false},
		{"a commit", sub("commit", "-q", "-m", "work"), true},
		{"a branch", sub("branch", "topic"), true},
		{"the refs packed", sub("pack-refs", "--all", "--prune"), false},
		{"a packed branch moves", sub("branch", "-f", "topic", "HEAD~1"), true},
		{"and is packed again", sub("pack-refs", "--all", "--prune"), false},
		{"a packed branch goes", sub("branch", "-D", "topic"), true},
		{"a fetch that brings nothing", sub("fetch", "-q"), false},
		{"the base branch moves", func() {
			git(t, f.other, "pull", "-q")
			git(t, f.other, "commit", "-q", "--allow-empty", "-m", "theirs")
			git(t, f.other, "push", "-q")
			git(t, f.path, "fetch", "-q")
		}, true},
		{"an edit in another checkout", write(f.project, "keep.txt", "elsewhere\n"), false},
	} {
		t.Run(step.name, func(t *testing.T) {
			step.do()
			got, told := now()
			if (got != last) != step.moves {
				t.Errorf("moved: %t, want %t", got != last, step.moves)
			}
			if step.moves && !told {
				t.Error("nobody was told")
			}
			last = got
		})
	}
	// What git reads besides the checkout: how far it looks for renames, what it ignores. The
	// store tells of neither, as before, and a read that comes compares again.
	for _, step := range []struct {
		name string
		do   func()
	}{
		{"the repository's configuration", sub("config", "diff.renameLimit", "7")},
		{"the files it ignores", write(filepath.Join(f.project, ".git", "info"), "exclude", "*.tmp\n")},
	} {
		t.Run(step.name, func(t *testing.T) {
			step.do()
			if got, _ := now(); got == last {
				t.Error("did not move")
			} else {
				last = got
			}
		})
	}

	total := func() (n int) {
		runner.mu.Lock()
		defer runner.mu.Unlock()
		for _, c := range runner.n {
			n += c
		}
		return n
	}
	before := total()
	for range 5 {
		if rev, err := f.h.store.CheckoutRevision(t.Context(), f.id, f.path); err != nil || rev != last {
			t.Errorf("read again: %q, %v", rev, err)
		}
	}
	if n := total() - before; n != 0 {
		t.Errorf("five reads ran git %d times", n)
	}
	if _, err := f.h.store.CheckoutRevision(t.Context(), f.id, f.base); !errors.Is(err, ErrNotFound) {
		t.Errorf("no such checkout: %v", err)
	}
}

// A submodule's own commit is part of what a comparison shows.
func TestCheckoutRevisionFollowsASubmodule(t *testing.T) {
	f := newCompareFixture(t)
	lib := filepath.Join(f.base, "lib")
	git(t, f.base, "init", "-q", "-b", "main", lib)
	git(t, lib, "commit", "-q", "--allow-empty", "-m", "one")
	git(t, f.path, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", lib, "lib")
	revision := func() string {
		t.Helper()
		f.h.fsChanged()
		f.h.settle()
		rev, err := f.h.store.CheckoutRevision(t.Context(), f.id, f.path)
		if err != nil {
			t.Fatal(err)
		}
		return rev
	}
	var seen []string
	for range 3 {
		git(t, filepath.Join(f.path, "lib"), "commit", "-q", "--allow-empty", "-m", "more")
		rev := revision()
		if slices.Contains(seen, rev) {
			t.Error("another commit in the submodule, and the same revision")
		}
		seen = append(seen, rev)
	}
	git(t, filepath.Join(f.path, "lib"), "pack-refs", "--all", "--prune")
	if revision() != seen[len(seen)-1] {
		t.Error("the submodule's refs were packed, and another revision")
	}
}

// Check is asked about the file that is open, before anything of it is read. A file that went
// away meanwhile is opened again, and only a file on disk has a Check.
func TestReadSourceChecksTheOpenFile(t *testing.T) {
	f := newCompareFixture(t)
	read := func(s DiffSource, file string, check func(*os.File) error) (FileVersion, error) {
		return f.h.store.ReadSource(t.Context(), SourceFileRequest{ProjectID: f.id, Path: f.path, Source: s, File: file, Check: check})
	}
	asked := 0
	refuse := errors.New("no")
	for _, tt := range []struct {
		name  string
		s     DiffSource
		file  string
		fails int
		err   error
		want  error
		asked int
	}{
		{"refused", sourceWorking, "new.txt", 99, refuse, refuse, 1},
		{"replaced once", sourceWorking, "new.txt", 1, os.ErrNotExist, nil, 2},
		{"replaced for ever", sourceWorking, "new.txt", 99, os.ErrNotExist, os.ErrNotExist, 5},
		{"not there", sourceWorking, "none.txt", 99, refuse, nil, 0},
		{"staged", sourceStaged, "keep.txt", 99, refuse, nil, 0},
		{"committed", sourceRef("HEAD"), "keep.txt", 99, refuse, nil, 0},
	} {
		asked = 0
		v, err := read(tt.s, tt.file, func(file *os.File) error {
			if filepath.Base(file.Name()) != tt.file {
				t.Errorf("%s: asked about %s", tt.name, file.Name())
			}
			if asked++; asked <= tt.fails {
				return tt.err
			}
			return nil
		})
		if !errors.Is(err, tt.want) || asked != tt.asked || err != nil && v.Present {
			t.Errorf("%s: %v after %d, %+v", tt.name, err, asked, v)
		}
	}
}
