package project

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// follows is a Follower that records each move it follows, and whether its context had ended.
type follows struct {
	mu    sync.Mutex
	moves []string
	// during runs inside the follower, as the caller's call goes on meanwhile.
	during func()
}

func (f *follows) follow(ctx context.Context, id, from, to string) {
	if f.during != nil {
		f.during()
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.moves = append(f.moves, id+" "+from+" -> "+to+" ended:"+map[bool]string{true: "yes", false: "no"}[ctx.Err() != nil])
}

func (f *follows) got() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.moves...)
}

// toFollow is what project_moves_following holds.
func toFollow(t *testing.T, h *harness) []string {
	t.Helper()
	rows, err := h.db.Query(`SELECT project_id || ' ' || from_path || ' -> ' || to_path FROM project_moves_following`)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			t.Fatal(err)
		}
		out = append(out, s)
	}
	return out
}

// The threads and tabs follow a move as soon as it is stored, on a context the caller cannot end:
// a call cut off during the refresh that comes after fails, but the move is whole, and the same
// call again is refused as already in the folder.
func TestLocateFollowsBeforeTheRefresh(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	r, err := h.store.Register(t.Context(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	fl := &follows{during: cancel} // the CLI's Ctrl-C, while the followers run
	if err := h.store.FollowMoves(t.Context(), fl.follow); err != nil {
		t.Fatal(err)
	}
	moved := f.project + "-moved"
	if err := os.Rename(f.project, moved); err != nil {
		t.Fatal(err)
	}
	if _, err := h.store.Locate(ctx, r.ID, moved); !errors.Is(err, context.Canceled) {
		t.Fatalf("Locate cut off during the refresh = %v; want it to fail as cancelled", err)
	}
	want := r.ID + " " + f.project + " -> " + moved + " ended:no"
	if got := fl.got(); len(got) != 1 || got[0] != want {
		t.Fatalf("followed %q; want %q", got, want)
	}
	if left := toFollow(t, h); len(left) != 0 {
		t.Errorf("still to follow: %q", left)
	}
	// The reconcile that the cut-off refresh asked for still runs; the project is at the new folder.
	if err := h.store.Refresh(t.Context(), r.ID); err != nil {
		t.Fatal(err)
	}
	if p, _ := h.store.Snapshot().Project(r.ID); p.Path != moved {
		t.Errorf("the project is at %s; want %s", p.Path, moved)
	}
	if _, err := h.store.Locate(t.Context(), r.ID, moved); err == nil || !strings.Contains(err.Error(), "already in") {
		t.Errorf("the same call again = %v; want it refused as already in the folder", err)
	}
}

// A move stored before the daemon stopped, whose followers had not run, follows at the next
// start, once; so does one with nothing set to follow it yet. Back where its id comes from, a
// project has no remembered folder, and what is still to follow keeps the first folder it left.
func TestAMoveStillToFollowFollowsAtTheStart(t *testing.T) {
	f := newFixture(t)
	dbPath := filepath.Join(t.TempDir(), "db.sqlite")
	h := startHarness(t, dbPath, Options{})
	r, err := h.store.Register(t.Context(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	b, c := f.project+"-b", f.project+"-c"
	for _, to := range []string{b, c} { // no follower: the daemon stopped before it ran
		if err := os.Rename(filepath.Join(f.base, filepath.Base(h.mustProject(t, r.ID).Path)), to); err != nil {
			t.Fatal(err)
		}
		if _, err := h.store.Locate(t.Context(), r.ID, to); err != nil {
			t.Fatal(err)
		}
	}
	want := r.ID + " " + f.project + " -> " + c
	if got := toFollow(t, h); len(got) != 1 || got[0] != want {
		t.Fatalf("still to follow %q; want %q", got, want)
	}
	h.close()

	h = startHarness(t, dbPath, Options{})
	fl := &follows{}
	if err := h.store.FollowMoves(t.Context(), fl.follow); err != nil {
		t.Fatal(err)
	}
	if got := fl.got(); len(got) != 1 || got[0] != want+" ended:no" {
		t.Fatalf("followed at the start %q; want %q", got, want)
	}
	if left := toFollow(t, h); len(left) != 0 {
		t.Errorf("still to follow after the start: %q", left)
	}

	// Back home, followed at once.
	if err := os.Rename(c, f.project); err != nil {
		t.Fatal(err)
	}
	if _, err := h.store.Locate(t.Context(), r.ID, f.project); err != nil {
		t.Fatal(err)
	}
	if got := fl.got(); len(got) != 2 || got[1] != r.ID+" "+c+" -> "+f.project+" ended:no" {
		t.Errorf("followed %q; want the move home too", got)
	}
	if left := toFollow(t, h); len(left) != 0 {
		t.Errorf("still to follow after the move home: %q", left)
	}
}

// mustProject is project id as the store has it now.
func (h *harness) mustProject(t *testing.T, id string) Project {
	t.Helper()
	p, ok := h.store.Snapshot().Project(id)
	if !ok {
		t.Fatalf("no project %s", id)
	}
	return p
}

// Two locates of one project close together may have their followers run in the other order: the
// second call's first. Each follows what the project's row says, the whole way from the first
// folder to the last, so the first to run takes the threads from A to C and the other, finding
// the row gone, does nothing; none leaves them at B.
func TestFollowersOfTwoLocatesInTheOtherOrder(t *testing.T) {
	f := newFixture(t)
	h := startHarness(t, "", Options{})
	r, err := h.store.Register(t.Context(), f.project)
	if err != nil {
		t.Fatal(err)
	}
	b, c := f.project+"-b", f.project+"-c"
	from := f.project
	for _, to := range []string{b, c} { // stored, and their followers not run yet
		if err := os.Rename(from, to); err != nil {
			t.Fatal(err)
		}
		if _, err := h.store.Locate(t.Context(), r.ID, to); err != nil {
			t.Fatal(err)
		}
		from = to
	}
	fl := &follows{}
	h.store.followMu.Lock()
	h.store.follower = fl.follow
	h.store.followMu.Unlock()
	h.store.follow(t.Context(), r.ID) // the second call's followers
	h.store.follow(t.Context(), r.ID) // then the first's
	want := r.ID + " " + f.project + " -> " + c + " ended:no"
	if got := fl.got(); len(got) != 1 || got[0] != want {
		t.Fatalf("followed %q; want %q alone", got, want)
	}
	if left := toFollow(t, h); len(left) != 0 {
		t.Errorf("still to follow: %q", left)
	}
}
