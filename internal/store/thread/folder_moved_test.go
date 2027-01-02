package thread

import (
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// movedThread moves every path at the folder or inside it, and no other.
func TestMovedThread(t *testing.T) {
	s := Thread{
		WorktreePath:        "/src/repo",
		CheckoutPaths:       map[string]string{"r1": "/src/repo", "r2": "/src/repo-api", "r3": "/src/repo/.worktrees/x"},
		PendingWorktreePath: "/src/repo/.worktrees/x",
		PendingMove:         &MoveTarget{Path: "/src/repo/.worktrees/x"},
		SpawnAddDirs:        []string{"/src/repo/docs", "/tmp"},
	}
	got, ok := movedThread(s, "/src/repo", "/code/repo")
	if !ok {
		t.Fatal("nothing changed")
	}
	if got.WorktreePath != "/code/repo" || got.PendingWorktreePath != "/code/repo/.worktrees/x" || got.PendingMove.Path != "/code/repo/.worktrees/x" {
		t.Errorf("moved = %s, pending %s, %s", got.WorktreePath, got.PendingWorktreePath, got.PendingMove.Path)
	}
	want := map[string]string{"r1": "/code/repo", "r2": "/src/repo-api", "r3": "/code/repo/.worktrees/x"}
	for k, v := range want {
		if got.CheckoutPaths[k] != v {
			t.Errorf("checkout %s = %s, want %s", k, got.CheckoutPaths[k], v)
		}
	}
	if !slices.Equal(got.SpawnAddDirs, []string{"/code/repo/docs", "/tmp"}) {
		t.Errorf("add dirs = %v", got.SpawnAddDirs)
	}
	if s.CheckoutPaths["r1"] != "/src/repo" || s.SpawnAddDirs[0] != "/src/repo/docs" || s.PendingMove.Path != "/src/repo/.worktrees/x" {
		t.Error("the thread given was changed")
	}
	if _, ok := movedThread(Thread{WorktreePath: "/src/repo-api"}, "/src/repo", "/code/repo"); ok {
		t.Error("a folder beside the moved one moved")
	}
}

// The threads in a moved folder take the new one, kept across a restart of the daemon; a
// running one restarts there once it is quiet, and its next start after a stop runs there.
func TestFolderMovedRetargetsThreads(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	s := e.connected(CreateOptions{ProjectID: "r1", CheckoutMode: true})
	e.waitFor(s.ID, "idle", func(s Thread) bool { return s.Status == StatusIdle })
	cid := argOf(e.argvOf(), "--session-id")
	e.writeTranscript(cid, userLine("earlier"))
	other := e.create(CreateOptions{NoProject: true})
	to := filepath.Join(filepath.Dir(e.wt), "moved", "repo")
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(e.wt, to); err != nil {
		t.Fatal(err)
	}
	if got := e.m.FolderMoved(e.ctx(), e.wt, to); !slices.Equal(got, []string{s.ID}) {
		t.Fatalf("FolderMoved changed %v, want [%s]", got, s.ID)
	}
	moved := e.waitFor(s.ID, "the new folder", func(th Thread) bool { return th.WorktreePath == to })
	if p, _ := moved.CheckoutPath("r1"); p != to {
		t.Errorf("checkout of r1 = %s, want %s", p, to)
	}
	realTo, err := filepath.EvalSymlinks(to) // the process's getwd: /var is /private/var
	if err != nil {
		t.Fatal(err)
	}
	sp := e.waitSpec(s.ID, "the process restarted in the new folder", func(sp fakeSpawn) bool { return sp.Cwd == realTo })
	if argOf(sp.Argv, "--resume") != cid {
		t.Errorf("restart argv %q, want --resume %s", sp.Argv, cid)
	}
	e.waitItems(s.ID, "the note", hasNote("The project's folder is now "+to+" (it was "+e.wt+"): this thread works there now. Claude restarts there once it is idle."))
	items := e.waitItems(s.ID, "the restart's line", func(items []Item) bool {
		return slices.ContainsFunc(items, func(it Item) bool { return it.Kind == KindCommandOutput && it.Text == FolderRestartNote+to })
	})
	if hasDirsRestartNote(items) {
		t.Errorf("the restart also says %q: its project list did not change", DirsRestartNote)
	}
	if got, _ := e.m.Get(e.ctx(), other.ID); got.WorktreePath != e.home {
		t.Errorf("a thread elsewhere moved to %s", got.WorktreePath)
	}
	e.restart()
	var again Thread
	again, err = e.m.Get(e.ctx(), s.ID)
	if err != nil {
		t.Fatal(err)
	}
	if again.WorktreePath != to {
		t.Fatalf("after a restart the thread runs in %s, want %s", again.WorktreePath, to)
	}
}

// moveRepo moves the env's repository folder, as the user does in Finder, and tells the store:
// the folder it moved to, and that path as the process's getwd has it (/var is /private/var).
func moveRepo(t *testing.T, e *env) (to, real string) {
	t.Helper()
	to = filepath.Join(filepath.Dir(e.wt), "moved", "repo")
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(e.wt, to); err != nil {
		t.Fatal(err)
	}
	real, err := filepath.EvalSymlinks(to)
	if err != nil {
		t.Fatal(err)
	}
	e.m.FolderMoved(e.ctx(), e.wt, to)
	return to, real
}

// spawns is how many processes the fake claude started.
func spawns(t *testing.T, e *env) int {
	t.Helper()
	d, err := os.ReadDir(e.spawns)
	if err != nil {
		t.Fatal(err)
	}
	return len(d)
}

// The move's restart waits for an open question: it stays, its answer reaches the process that
// asked, and Claude restarts in the new folder only after the turn.
func TestFolderMovedKeepsAnOpenQuestion(t *testing.T) {
	t.Parallel()
	e := newFixtureEnv(t, "write-allow")
	s := e.create(CreateOptions{ProjectID: "r1", CheckoutMode: true, PermissionMode: PermissionSupervised, InitialPrompt: "write"})
	e.waitFor(s.ID, "the permission question", func(s Thread) bool { return s.Status == StatusNeedsAttention })
	_, real := moveRepo(t, e)
	time.Sleep(50 * time.Millisecond)
	p := e.items(s.ID).Pending
	if n := spawns(t, e); n != 1 || len(p) != 1 {
		t.Fatalf("with the question open: %d processes, %d questions; want 1 and 1", n, len(p))
	}
	if _, err := e.m.Respond(e.ctx(), s.ID, p[0].RequestID, Decision{Allow: true}); err != nil {
		t.Fatalf("the answer after the move: %v", err)
	}
	e.waitSpec(s.ID, "the restart in the new folder", func(sp fakeSpawn) bool { return sp.Cwd == real })
	items := e.items(s.ID).Items
	i := slices.IndexFunc(items, func(it Item) bool { return it.Request != nil })
	if i < 0 || items[i].Request.State != RequestAllowed || !hasTurnEnd(items) {
		t.Errorf("the question did not end as answered, or the turn did not end:\n%s", describeItems(items))
	}
}

// The move's restart waits for a queued message too: it goes to the process it was queued for,
// whose turn for it ends before Claude restarts in the new folder.
func TestFolderMovedKeepsAQueuedMessage(t *testing.T) {
	t.Parallel()
	// Two turns: the permission question, then the reply to the queued message.
	two := filepath.Join(t.TempDir(), "two.jsonl")
	var b []byte
	for _, name := range []string{"write-allow", "text-table"} {
		part, err := os.ReadFile(fixturePath(name))
		if err != nil {
			t.Fatal(err)
		}
		b = append(b, part...)
	}
	if err := os.WriteFile(two, b, 0o600); err != nil {
		t.Fatal(err)
	}
	e := newFixtureEnvAt(t, two, []string{"CF_FAKE_CLAUDE_QUEUE=1"})
	s := e.create(CreateOptions{ProjectID: "r1", CheckoutMode: true, PermissionMode: PermissionSupervised, InitialPrompt: "write"})
	e.waitFor(s.ID, "the permission question", func(s Thread) bool { return s.Status == StatusNeedsAttention })
	first := e.pid(s.ID)
	if _, err := e.m.Send(e.ctx(), s.ID, Message{Text: "and then this"}); err != nil {
		t.Fatal(err)
	}
	e.waitItems(s.ID, "the message queued", func(items []Item) bool {
		return slices.ContainsFunc(items, func(it Item) bool { return it.Kind == KindUserMessage && it.Queued })
	})
	_, real := moveRepo(t, e)
	time.Sleep(50 * time.Millisecond)
	if n := spawns(t, e); n != 1 {
		t.Fatalf("with a message queued: %d processes, want 1", n)
	}
	p := e.items(s.ID).Pending
	if _, err := e.m.Respond(e.ctx(), s.ID, p[0].RequestID, Decision{Allow: true}); err != nil {
		t.Fatal(err)
	}
	e.waitSpec(s.ID, "the restart in the new folder", func(sp fakeSpawn) bool { return sp.Cwd == real })
	log, err := os.ReadFile(e.log + "." + strconv.Itoa(first))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(log), "and then this") {
		t.Errorf("the queued message never reached the process it was queued for")
	}
	for _, it := range e.items(s.ID).Items {
		if it.Kind == KindUserMessage && it.Text == "and then this" && (it.Queued || it.Unsent) {
			t.Errorf("the queued message: queued %v, not sent %v", it.Queued, it.Unsent)
		}
	}
}
