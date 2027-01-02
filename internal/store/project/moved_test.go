package project

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/refuse"
)

// A project whose folder moved takes the new folder and keeps its id; the worktrees follow,
// git works in all of them again, and the old path reads as any other folder.
func TestLocateKeepsTheIDAndRepairsWorktrees(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	made, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: "made"})
	if err != nil {
		t.Fatal(err)
	}
	inside := filepath.Join(f.project, ".worktrees", "own")
	git(t, f.project, "worktree", "add", "-q", "-b", "own", inside)
	if err := h.store.Refresh(ctx, r.ID); err != nil {
		t.Fatal(err)
	}

	to := filepath.Join(f.base, "elsewhere", "proj")
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(f.project, to); err != nil {
		t.Fatal(err)
	}
	got, err := h.store.Locate(ctx, r.ID, to)
	if err != nil {
		t.Fatal(err)
	}
	if got.Project.ID != r.ID || got.Project.Path != to || got.Project.Error != "" {
		t.Fatalf("moved = %s at %s (error %q); want %s at %s", got.Project.ID, got.Project.Path, got.Project.Error, r.ID, to)
	}
	paths := map[string]bool{}
	for _, w := range got.Project.Worktrees {
		paths[w.Path] = true
	}
	movedInside := filepath.Join(to, ".worktrees", "own")
	for _, want := range []string{to, made.Path, movedInside} {
		if !paths[want] {
			t.Errorf("worktrees = %v; want %s among them", paths, want)
		}
	}
	for _, dir := range []string{made.Path, movedInside} {
		if out := git(t, dir, "rev-parse", "--show-toplevel"); out != dir {
			t.Errorf("git in %s: toplevel %s", dir, out)
		}
	}

	// The old path is free again: something new there is another project.
	git(t, f.base, "init", "-q", "-b", "main", f.project)
	again, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	if again.ID == r.ID || again.Path != f.project {
		t.Fatalf("the old path registered as %s at %s; want a project of its own", again.ID, again.Path)
	}
}

// The folders Locate refuses, each with why.
func TestLocateRefuses(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	other, err := h.store.Register(ctx, f.other)
	if err != nil {
		t.Fatal(err)
	}
	unrelated := filepath.Join(f.base, "unrelated")
	git(t, f.base, "init", "-q", "-b", "main", unrelated)
	git(t, unrelated, "commit", "-q", "--allow-empty", "-m", "one")
	git(t, unrelated, "remote", "add", "origin", "https://user:s3cret@example.com/other.git") // a token: never quoted
	plain := filepath.Join(f.base, "plain")
	if err := os.Mkdir(plain, 0o755); err != nil {
		t.Fatal(err)
	}
	// Still there: no move yet.
	if _, err := h.store.Locate(ctx, r.ID, plain); !errors.Is(err, ErrFailedPrecondition) || !strings.Contains(err.Error(), "still there") {
		t.Fatalf("move of a project whose folder stands = %v; want its refusal", err)
	}
	moved := f.project + "-moved"
	if err := os.Rename(f.project, moved); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name, path, want string
	}{
		{"another project's folder", f.other, "folder of project " + other.Name},
		{"not git", plain, "not a git repository"},
		{"another origin", unrelated, "origin is https://example.com/other.git"},
		{"outside the root", "/", "outside your home directory"},
		{"no such folder", filepath.Join(f.base, "nope"), "does not exist"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := h.store.Locate(ctx, r.ID, tt.path)
			if err == nil || !strings.Contains(err.Error(), tt.want) || strings.Contains(err.Error(), "s3cret") {
				t.Fatalf("Locate(%s) = %v; want it refused with %q, and no password", tt.path, err, tt.want)
			}
		})
	}
	if _, err := h.store.Locate(ctx, "nope", moved); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Locate of an unknown project = %v; want NotFound", err)
	}
	if p, _ := h.store.Snapshot().Project(r.ID); p.Path != f.project {
		t.Fatalf("a refused move changed the path to %s", p.Path)
	}
}

// Without an origin the new folder has to have the commit last seen checked out: a copy of
// the repository passes, an unrelated one does not.
func TestLocateWithoutOriginChecksTheCommit(t *testing.T) {
	f := newFixture(t)
	git(t, f.project, "remote", "remove", "origin")
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	unrelated := filepath.Join(f.base, "unrelated")
	git(t, f.base, "init", "-q", "-b", "main", unrelated)
	git(t, unrelated, "commit", "-q", "--allow-empty", "-m", "one")
	moved := f.project + "-moved"
	if err := os.Rename(f.project, moved); err != nil {
		t.Fatal(err)
	}
	// It says what it compared, so that a copy that lacks the commit can be brought up to it.
	_, err = h.store.Locate(ctx, r.ID, unrelated)
	if err == nil || !strings.Contains(err.Error(), "does not have commit ") || !strings.Contains(err.Error(), "last had checked out in "+f.project) ||
		!strings.Contains(err.Error(), "has no origin") || !strings.Contains(err.Error(), "fetch the commit into it") {
		t.Fatalf("Locate to an unrelated repository = %v; want it refused with what was compared", err)
	}
	got, err := h.store.Locate(ctx, r.ID, moved)
	if err != nil || got.Project.Path != moved {
		t.Fatalf("Locate to the moved folder = %s, %v", got.Project.Path, err)
	}
}

// A project without git takes any folder, and one that has git by now becomes a git project.
func TestLocateWithoutGit(t *testing.T) {
	isolateGit(t)
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	notes := filepath.Join(base, "notes")
	if err := os.Mkdir(notes, 0o755); err != nil {
		t.Fatal(err)
	}
	r, err := h.store.Register(ctx, notes)
	if err != nil {
		t.Fatal(err)
	}
	to := filepath.Join(base, "notes-moved")
	if err := os.Rename(notes, to); err != nil {
		t.Fatal(err)
	}
	git(t, base, "init", "-q", "-b", "main", to)
	got, err := h.store.Locate(ctx, r.ID, to)
	if err != nil {
		t.Fatal(err)
	}
	if got.Project.Path != to || !got.Project.Git {
		t.Fatalf("moved = %s, git %v; want %s with git", got.Project.Path, got.Project.Git, to)
	}
}

// A wrong pick, a clone of the same origin, is taken (it is the same repository by every check
// there is), and locating again with the right folder corrects it. The pick writes nothing into
// the worktrees, which the clone does not have: they are left, each named, and the right folder
// repairs them, those inside it too.
func TestLocateAgainCorrectsAWrongPick(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	made, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: "made"})
	if err != nil {
		t.Fatal(err)
	}
	git(t, f.project, "worktree", "add", "-q", "-b", "own", filepath.Join(f.project, ".worktrees", "own"))
	if err := h.store.Refresh(ctx, r.ID); err != nil {
		t.Fatal(err)
	}
	link := readFile(t, filepath.Join(made.Path, ".git"))
	right := filepath.Join(f.base, "right")
	if err := os.Rename(f.project, right); err != nil {
		t.Fatal(err)
	}

	wrong, err := h.store.Locate(ctx, r.ID, f.other)
	if err != nil {
		t.Fatal(err)
	}
	if wrong.Project.Path != f.other {
		t.Fatalf("located at %s; want %s", wrong.Project.Path, f.other)
	}
	left := map[string]string{}
	for _, l := range wrong.Left {
		left[l.Path] = l.Why
	}
	if why := left[made.Path]; !strings.Contains(why, "has no worktree") {
		t.Errorf("the app's worktree is left for %q; want it named as not this repository's (left: %v)", why, left)
	}
	if why := left[filepath.Join(f.other, ".worktrees", "own")]; why != "it is not there" {
		t.Errorf("the worktree inside is left for %q; want it named as missing (left: %v)", why, left)
	}
	if got := readFile(t, filepath.Join(made.Path, ".git")); got != link {
		t.Fatalf("the wrong pick rewrote %s/.git: %q, was %q", made.Path, got, link)
	}

	// The clone is still there, and was only located at: locating again is how it is corrected.
	got, err := h.store.Locate(ctx, r.ID, right)
	if err != nil {
		t.Fatal(err)
	}
	if got.Project.ID != r.ID || got.Project.Path != right || len(got.Left) != 0 {
		t.Fatalf("located %s at %s, left %v; want %s at %s, none left", got.Project.ID, got.Project.Path, got.Left, r.ID, right)
	}
	for _, dir := range []string{made.Path, filepath.Join(right, ".worktrees", "own")} {
		if out := git(t, dir, "rev-parse", "--show-toplevel"); out != dir {
			t.Errorf("git in %s: toplevel %s", dir, out)
		}
	}
}

// A locked worktree and a missing one are left as they are, and named; the others are repaired.
func TestLocateLeavesLockedAndMissingWorktrees(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	gone, err := h.store.CreateWorktree(ctx, CreateWorktreeOptions{ProjectID: r.ID, Branch: "gone"})
	if err != nil {
		t.Fatal(err)
	}
	locked := filepath.Join(f.project, ".worktrees", "locked")
	git(t, f.project, "worktree", "add", "-q", "-b", "locked", locked)
	git(t, f.project, "worktree", "lock", locked)
	works := filepath.Join(f.project, ".worktrees", "works")
	git(t, f.project, "worktree", "add", "-q", "-b", "works", works)
	if err := h.store.Refresh(ctx, r.ID); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(gone.Path); err != nil {
		t.Fatal(err)
	}
	to := f.project + "-moved"
	if err := os.Rename(f.project, to); err != nil {
		t.Fatal(err)
	}
	movedLocked := filepath.Join(to, ".worktrees", "locked")
	link := readFile(t, filepath.Join(movedLocked, ".git"))

	got, err := h.store.Locate(ctx, r.ID, to)
	if err != nil {
		t.Fatal(err)
	}
	left := map[string]string{}
	for _, l := range got.Left {
		left[l.Path] = l.Why
	}
	if len(left) != 2 || !strings.Contains(left[movedLocked], "locked") || left[gone.Path] != "it is not there" {
		t.Fatalf("left %v; want %s as locked and %s as missing", left, movedLocked, gone.Path)
	}
	if got := readFile(t, filepath.Join(movedLocked, ".git")); got != link {
		t.Errorf("the locked worktree's .git was rewritten: %q, was %q", got, link)
	}
	movedWorks := filepath.Join(to, ".worktrees", "works")
	if out := git(t, movedWorks, "rev-parse", "--show-toplevel"); out != movedWorks {
		t.Errorf("git in %s: toplevel %s", movedWorks, out)
	}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// A located project's id stays with the folder it lives at, past its removal and a restart:
// adding that folder again gives the id back (and so its threads), as adding a removed
// project's folder again does, while a project added at the folder it left gets an id of its
// own, so that the old threads do not show under it.
func TestLocatedIDAfterRemoval(t *testing.T) {
	type step struct {
		name string
		// run moves the project (r, first registered at f.project) and removes it; it returns
		// the folders to add afterwards, each with whether it must get r's id back.
		run func(t *testing.T, h *harness, f fixture, id string) map[string]bool
	}
	ctx := context.Background()
	rename := func(t *testing.T, from, to string) {
		t.Helper()
		if err := os.Rename(from, to); err != nil {
			t.Fatal(err)
		}
	}
	locate := func(t *testing.T, h *harness, id, to string) {
		t.Helper()
		if _, err := h.store.Locate(ctx, id, to); err != nil {
			t.Fatal(err)
		}
	}
	remove := func(t *testing.T, h *harness, id string) {
		t.Helper()
		if err := h.store.Unregister(ctx, id); err != nil {
			t.Fatal(err)
		}
	}
	tests := []step{
		{"moved, removed, then the old folder added", func(t *testing.T, h *harness, f fixture, id string) map[string]bool {
			b := f.project + "-b"
			rename(t, f.project, b)
			locate(t, h, id, b)
			remove(t, h, id)
			git(t, f.base, "init", "-q", "-b", "main", f.project)
			return map[string]bool{f.project: false}
		}},
		{"moved, removed, then the new folder added", func(t *testing.T, h *harness, f fixture, id string) map[string]bool {
			b := f.project + "-b"
			rename(t, f.project, b)
			locate(t, h, id, b)
			remove(t, h, id)
			return map[string]bool{b: true}
		}},
		{"moved, removed, then both added", func(t *testing.T, h *harness, f fixture, id string) map[string]bool {
			b := f.project + "-b"
			rename(t, f.project, b)
			locate(t, h, id, b)
			remove(t, h, id)
			git(t, f.base, "init", "-q", "-b", "main", f.project)
			return map[string]bool{f.project: false, b: true}
		}},
		{"moved and back, removed, then added", func(t *testing.T, h *harness, f fixture, id string) map[string]bool {
			b := f.project + "-b"
			rename(t, f.project, b)
			locate(t, h, id, b)
			rename(t, b, f.project)
			locate(t, h, id, f.project)
			remove(t, h, id)
			git(t, f.base, "init", "-q", "-b", "main", b)
			return map[string]bool{f.project: true, b: false}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			dbPath := filepath.Join(t.TempDir(), "db.sqlite")
			h := startHarness(t, dbPath, Options{})
			r, err := h.store.Register(ctx, f.project)
			if err != nil {
				t.Fatal(err)
			}
			adds := tt.run(t, h, f, r.ID)
			h.close()
			h = startHarness(t, dbPath, Options{}) // what is remembered is stored
			defer h.close()
			ids := map[string]string{}
			for _, path := range slices.Sorted(maps.Keys(adds)) {
				got, err := h.store.Register(ctx, path)
				if err != nil {
					t.Fatal(err)
				}
				if back := got.ID == r.ID; back != adds[path] {
					t.Errorf("%s added as %s; the removed project's id (%s) back: %v, want %v", path, got.ID, r.ID, back, adds[path])
				}
				if was, ok := ids[got.ID]; ok {
					t.Errorf("%s and %s both got id %s", was, path, got.ID)
				}
				ids[got.ID] = path
			}
		})
	}
}

// A project added at the folder a located project left has an id of its own, and is not
// located: its folder standing refuses a move as for any project.
func TestAProjectAtAVacatedFolderIsNotLocated(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	ctx := context.Background()
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	b := f.project + "-b"
	if err := os.Rename(f.project, b); err != nil {
		t.Fatal(err)
	}
	if _, err := h.store.Locate(ctx, r.ID, b); err != nil {
		t.Fatal(err)
	}
	git(t, f.base, "init", "-q", "-b", "main", f.project)
	fresh, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	if fresh.ID == r.ID || fresh.ID == projectID(f.project) {
		t.Fatalf("a project at the vacated folder got %s; want neither %s's id nor the folder's own hash", fresh.ID, r.ID)
	}
	plain := filepath.Join(f.base, "plain")
	if err := os.Mkdir(plain, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := h.store.Locate(ctx, fresh.ID, plain); err == nil || !strings.Contains(err.Error(), "still there") {
		t.Fatalf("Locate of a project whose folder stands = %v; want it refused as still there", err)
	}
}

// An origin is compared and quoted without a user and password: they can be a token.
func TestWithoutLogin(t *testing.T) {
	for in, want := range map[string]string{
		"https://user:tok/en@github.com/acme/proj.git": "https://github.com/acme/proj.git",
		"https://github.com/acme/proj.git":             "https://github.com/acme/proj.git",
		"ssh://git@github.com/acme/proj.git":           "ssh://github.com/acme/proj.git",
		"git@github.com:acme/proj.git":                 "git@github.com:acme/proj.git",
		"../proj.git":                                  "../proj.git",
	} {
		if got := withoutLogin(in); got != want {
			t.Errorf("withoutLogin(%q) = %q, want %q", in, got, want)
		}
	}
}

// A login in an origin's URL (a token) is in no answer, log line or event of Locate, refused or
// not, and does not tell one repository from another: the same origin with another login is the
// same repository.
func TestLocateNeverShowsALogin(t *testing.T) {
	f := newFixture(t)
	logs := &syncBuffer{}
	h := startHarness(t, "", Options{Log: slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug}))})
	ctx := context.Background()
	git(t, f.project, "remote", "set-url", "origin", "https://ann:tok-one@example.com/acme/proj.git")
	r, err := h.store.Register(ctx, f.project)
	if err != nil {
		t.Fatal(err)
	}
	unrelated := filepath.Join(f.base, "unrelated")
	git(t, f.base, "init", "-q", "-b", "main", unrelated)
	git(t, unrelated, "remote", "add", "origin", "https://ann:tok-two@example.com/acme/other.git")
	moved := f.project + "-moved"
	if err := os.Rename(f.project, moved); err != nil {
		t.Fatal(err)
	}
	git(t, moved, "remote", "set-url", "origin", "https://bob:tok-three@example.com/acme/proj.git")

	var answers []string
	_, err = h.store.Locate(ctx, r.ID, unrelated)
	if err == nil {
		t.Fatal("another origin was taken")
	}
	answers = append(answers, err.Error())
	got, err := h.store.Locate(ctx, r.ID, moved)
	if err != nil {
		t.Fatalf("the same origin with another login: %v", err)
	}
	answers = append(answers, fmt.Sprintf("%+v", got))
	for _, e := range drainEvents(h) {
		answers = append(answers, fmt.Sprintf("%+v", e))
	}
	answers = append(answers, logs.String())
	for _, a := range answers {
		if strings.Contains(a, "tok-") {
			t.Errorf("a login is shown: %s", a)
		}
	}
	if rep, ok := h.store.RepositoryOf(r.ID); !ok || rep.OriginURL != "https://example.com/acme/proj.git" {
		t.Errorf("RepositoryOf = %+v, %v; want the origin without its login", rep, ok)
	}
	if !strings.Contains(answers[0], "origin is https://example.com/acme/other.git") {
		t.Errorf("refusal %q; want the origins without their login", answers[0])
	}
}

// brokenGitRunner fails the git commands named in fail (by folder, then by first argument) as git
// that timed out or broke would, and runs the others.
type brokenGitRunner struct {
	next Runner
	fail map[string]map[string]error
}

func (r brokenGitRunner) Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	if err := r.fail[dir][args[0]]; err != nil {
		return nil, err
	}
	return r.next.Run(ctx, dir, args...)
}

// SameRepository says "another repository" only where git answered so: an origin that differs,
// none at all, or a commit that is not there. Where git could not tell, as when it timed out or
// broke, the refusal may pass and says to try again, with no login from git's own words.
func TestSameRepositoryTellsAnAnswerFromAFailure(t *testing.T) {
	base, _ := filepath.EvalSymlinks(t.TempDir())
	repoAt := func(name, origin string) string {
		dir := filepath.Join(base, name)
		git(t, base, "init", "-q", "-b", "main", dir)
		git(t, dir, "commit", "-q", "--allow-empty", "-m", "one")
		if origin != "" {
			git(t, dir, "remote", "add", "origin", origin)
		}
		return dir
	}
	other, none := repoAt("other", "https://example.com/acme/other.git"), repoAt("none", "")
	slowOrigin, brokenLookup := repoAt("slow-origin", "https://example.com/acme/proj.git"), repoAt("broken-lookup", "")
	h := startHarness(t, "", Options{AllowedRoot: base, Runner: brokenGitRunner{next: ExecRunner{}, fail: map[string]map[string]error{
		slowOrigin: {"remote": &GitError{Dir: slowOrigin, ExitCode: -1, Err: context.DeadlineExceeded,
			Stderr: "fatal: unable to access 'https://ann:tok-one@example.com/acme/proj.git/': timed out"}},
		brokenLookup: {"cat-file": &GitError{Dir: brokenLookup, ExitCode: -1, Err: errors.New("signal: killed")}},
	}}})
	withOrigin := Repository{Name: "proj", Path: "/old/proj", Git: true, OriginURL: "https://ann:tok-two@example.com/acme/proj.git"}
	withHead := Repository{Name: "proj", Path: "/old/proj", Git: true, Head: "0123456789012345678901234567890123456789"}
	tests := []struct {
		name    string
		was     Repository
		dir     string
		passing bool
		want    string
	}{
		{"another origin, answered", withOrigin, other, false, "origin is https://example.com/acme/other.git, and proj's is https://example.com/acme/proj.git"},
		{"no origin, answered", withOrigin, none, false, "has no origin"},
		{"the commit is not there, answered", withHead, none, false, "does not have commit 01234567"},
		{"the origin could not be read", withOrigin, slowOrigin, true, "could not check the folder at " + slowOrigin + ": fatal: unable to access 'https://example.com/acme/proj.git/': timed out; try again"},
		{"the commit lookup failed", withHead, brokenLookup, true, "could not check the folder at " + brokenLookup + ": signal: killed; try again"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := h.store.SameRepository(t.Context(), tt.was, tt.dir, true)
			if err == nil || !errors.Is(err, ErrFailedPrecondition) || errors.Is(err, refuse.ErrPassing) != tt.passing {
				t.Fatalf("SameRepository = %v; want a refusal that may pass: %v", err, tt.passing)
			}
			if !strings.Contains(err.Error(), tt.want) || strings.Contains(err.Error(), "tok-") {
				t.Errorf("SameRepository = %q; want %q in it, and no login", err, tt.want)
			}
		})
	}
}
