package thread

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTurnReport(t *testing.T) {
	t.Parallel()
	t0 := time.Date(2026, 11, 7, 12, 0, 0, 0, time.UTC)
	now := t0.Add(time.Minute)
	finished := Report{Status: ReportFinished, Summary: "Pushed it. Tests pass.", At: now}
	tests := []struct {
		name string
		rep  Report
		want Report
	}{
		{"none: the daemon files it", Report{}, finished},
		{"done in this turn stays", Report{Status: ReportDone, Summary: "x", At: t0.Add(time.Second)}, Report{Status: ReportDone, Summary: "x", At: t0.Add(time.Second)}},
		{"blocked in this turn stays", Report{Status: ReportBlocked, Summary: "x", At: t0}, Report{Status: ReportBlocked, Summary: "x", At: t0}},
		{"progress in this turn stays", Report{Status: ReportProgress, Summary: "x", At: t0}, Report{Status: ReportProgress, Summary: "x", At: t0}},
		{"done from an earlier turn is replaced", Report{Status: ReportDone, Summary: "old", At: t0.Add(-time.Hour)}, finished},
		{"finished from an earlier turn is replaced", Report{Status: ReportFinished, Summary: "old", At: t0.Add(-time.Hour)}, finished},
		{"finished after the last message moves on: a turn Claude started itself", Report{Status: ReportFinished, Summary: "old", At: t0.Add(time.Second)}, finished},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := turnReport(tt.rep, t0, "Pushed it.\nTests pass.", now); got != tt.want {
				t.Errorf("got %+v, want %+v", got, tt.want)
			}
		})
	}
	long := turnReport(Report{}, t0, strings.Repeat("a", MaxReportSummaryRunes+50), now)
	if n := len([]rune(long.Summary)); n > MaxReportSummaryRunes {
		t.Errorf("summary is %d runes", n)
	}
}

// lastTurn: the turn starts at the first top-level user message after the turn before it
// ended; a message Claude read mid-turn (a steer, an ask's answer) does not restart it.
func TestLastTurn(t *testing.T) {
	t.Parallel()
	t0 := time.Date(2026, 11, 8, 8, 58, 34, 0, time.UTC)
	at := func(s int) time.Time { return t0.Add(time.Duration(s) * time.Second) }
	user := func(s int) Item { return Item{Kind: KindUserMessage, Text: "m", CreatedAt: at(s)} }
	said := func(text string, s int) Item { return Item{Kind: KindAssistantText, Text: text, CreatedAt: at(s)} }
	end := func(s int) Item { return Item{Kind: KindTurnEnd, CreatedAt: at(s)} }
	tests := []struct {
		name           string
		items          []Item
		started, ended time.Time
		text           string
	}{
		{"none", nil, time.Time{}, time.Time{}, ""},
		{"one turn", []Item{user(0), said("Done.", 5), end(6)}, at(0), at(6), "Done."},
		{"a steer mid-turn keeps the start", []Item{user(0), said("Asked.", 3), user(9), said("Answered.", 12), end(15)}, at(0), at(15), "Answered."},
		{"a steer, no text after it", []Item{user(0), said("Asked.", 3), user(9), end(15)}, at(0), at(15), ""},
		{"a follow-up after the end is a new turn", []Item{user(0), said("A.", 3), end(4), user(20), said("B.", 25), end(26)}, at(20), at(26), "B."},
		{"the next turn still running", []Item{user(0), end(4), user(20), said("B.", 25)}, at(20), time.Time{}, "B."},
		{"a queued message not read yet", []Item{user(0), said("Working.", 3), {Kind: KindUserMessage, CreatedAt: at(9), Queued: true}}, at(0), time.Time{}, "Working."},
		{"a subagent's message", []Item{user(0), {Kind: KindUserMessage, CreatedAt: at(9), ParentToolUseID: "tu"}, said("Done.", 12), end(13)}, at(0), at(13), "Done."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			started, ended, text := lastTurn(tt.items)
			if !started.Equal(tt.started) || !ended.Equal(tt.ended) || text != tt.text {
				t.Errorf("lastTurn = %v, %v, %q; want %v, %v, %q", started, ended, text, tt.started, tt.ended, tt.text)
			}
		})
	}
}

// An explicit report filed before a steer in the same turn stays the turn's report: the
// daemon's finished does not replace it.
func TestTurnReportAcrossASteer(t *testing.T) {
	t.Parallel()
	t0 := time.Date(2026, 11, 8, 8, 58, 34, 0, time.UTC)
	blocked := Report{Status: ReportBlocked, Summary: "no key", At: t0.Add(5 * time.Second)}
	tests := []struct {
		name  string
		items []Item
		want  ReportStatus
	}{
		{"a steer after the report", []Item{
			{Kind: KindUserMessage, CreatedAt: t0}, {Kind: KindUserMessage, CreatedAt: t0.Add(9 * time.Second)},
			{Kind: KindAssistantText, Text: "Stopped.", CreatedAt: t0.Add(12 * time.Second)}, {Kind: KindTurnEnd, CreatedAt: t0.Add(15 * time.Second)},
		}, ReportBlocked},
		{"a follow-up turn after the report", []Item{
			{Kind: KindUserMessage, CreatedAt: t0}, {Kind: KindTurnEnd, CreatedAt: t0.Add(6 * time.Second)},
			{Kind: KindUserMessage, CreatedAt: t0.Add(9 * time.Second)}, {Kind: KindAssistantText, Text: "Fixed.", CreatedAt: t0.Add(12 * time.Second)},
		}, ReportFinished},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			started, _, text := lastTurn(tt.items)
			if got := turnReport(blocked, started, text, t0.Add(20*time.Second)); got.Status != tt.want {
				t.Errorf("report = %+v, want %v", got, tt.want)
			}
		})
	}
}

// A message that reached the thread after the wake fired does not take its last message away.
func TestItemsUntil(t *testing.T) {
	t.Parallel()
	t0 := time.Date(2026, 11, 7, 12, 0, 0, 0, time.UTC)
	items := []Item{{Kind: KindUserMessage, CreatedAt: t0}, {Kind: KindAssistantText, Text: "Done.", CreatedAt: t0.Add(time.Second)},
		{Kind: KindTurnEnd, CreatedAt: t0.Add(time.Second)}, {Kind: KindUserMessage, CreatedAt: t0.Add(3 * time.Second)}}
	_, _, text := lastTurn(itemsUntil(items, t0.Add(2*time.Second)))
	if text != "Done." {
		t.Errorf("text = %q", text)
	}
	if n := len(itemsUntil(items, t0.Add(time.Minute))); n != 4 {
		t.Errorf("%d items", n)
	}
}

func TestParseShortstat(t *testing.T) {
	t.Parallel()
	tests := []struct {
		in      string
		f, a, d int
	}{
		{" 3 files changed, 41 insertions(+), 2 deletions(-)", 3, 41, 2},
		{" 1 file changed, 1 insertion(+)", 1, 1, 0},
		{" 2 files changed, 7 deletions(-)", 2, 0, 7},
		{"", 0, 0, 0},
	}
	for _, tt := range tests {
		if f, a, d := parseShortstat(tt.in); f != tt.f || a != tt.a || d != tt.d {
			t.Errorf("%q = %d %d %d", tt.in, f, a, d)
		}
	}
}

// Against a real repository: a local branch, then pushed, then behind its push, then dirty.
func TestGitCheckoutFacts(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	origin, repo := filepath.Join(dir, "origin.git"), filepath.Join(dir, "repo")
	git := func(d string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", d}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@e", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@e")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(repo, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(repo, 0o700); err != nil {
		t.Fatal(err)
	}
	git(dir, "init", "--bare", "--initial-branch=main", origin)
	git(repo, "init", "--initial-branch=main")
	write("a.txt", "one\n")
	git(repo, "add", ".")
	git(repo, "commit", "-m", "one")
	git(repo, "remote", "add", "origin", origin)
	git(repo, "push", "origin", "main")
	git(repo, "switch", "-c", "cf/work")
	write("a.txt", "two\nthree\n")
	git(repo, "commit", "-am", "two")

	// What git says, however long it takes: the limit on a wake's git calls is not what this
	// is about.
	ctx := context.Background()
	f, ok := readCheckoutFacts(ctx, repo, "main")
	if !ok || f.Branch != "cf/work" || f.Head == "" || f.Pushed || f.Unpushed != 1 || f.Base != "origin/main" || f.Files != 1 || f.Added != 2 || f.Deleted != 1 {
		t.Fatalf("before the push: %+v %v", f, ok)
	}
	git(repo, "push", "origin", "HEAD")
	if f, _ = readCheckoutFacts(ctx, repo, "main"); !f.Pushed || f.Unpushed != 0 || f.touched() != true {
		t.Fatalf("pushed: %+v", f)
	}
	write("a.txt", "four\n")
	write("b.txt", "new\n")
	git(repo, "commit", "-m", "three", "a.txt")
	if f, _ = readCheckoutFacts(ctx, repo, "main"); f.Pushed || f.Unpushed != 1 || f.Uncommitted != 1 {
		t.Fatalf("ahead of its push, with an untracked file: %+v", f)
	}
	// No default branch known yet: what can be read still is.
	if f, ok = readCheckoutFacts(ctx, repo, ""); !ok || f.Base != "" || f.Files != 0 || f.Unpushed != 1 {
		t.Fatalf("no base: %+v %v", f, ok)
	}
	if _, ok := readCheckoutFacts(ctx, filepath.Join(dir, "missing"), "main"); ok {
		t.Fatal("a missing folder has facts")
	}
}

// End to end on the fake claude: a created thread's turn ends without a report, the daemon
// files finished, and its creator's wake has the whole message and the git facts.
func TestCreatedThreadTurnEndsInAReport(t *testing.T) {
	t.Parallel()
	e := newFixtureEnvAt(t, fixturePath("text-table"), nil, func(o *Options) {
		o.CheckoutFacts = func(context.Context, string, string) (CheckoutFacts, bool) {
			return CheckoutFacts{Branch: "cf/work", Head: "3f2a1c", Pushed: true, Files: 2}, true
		}
	})
	parent := e.stopped("parent")
	kid := e.create(CreateOptions{Name: "kid", InitialPrompt: "go", CreatedBy: parent.ID, Notify: true})
	s := e.waitFor(kid.ID, "the daemon's report", func(s Thread) bool { return s.Report.Status == ReportFinished })
	if s.Report.At.IsZero() {
		t.Errorf("report = %+v", s.Report)
	}
	items := e.waitItems(parent.ID, "the wake", func(items []Item) bool { return len(wakes(items)) == 1 })
	w := wakes(items)[0]
	if !strings.Contains(w.WakeJSON, `"last_message"`) || strings.Contains(w.WakeJSON, `"report": {`) {
		t.Errorf("wake json:\n%s", w.WakeJSON)
	}
}

// A user's own thread gets no report it did not file.
func TestUserThreadTurnFilesNoReport(t *testing.T) {
	t.Parallel()
	e := newFixtureEnvAt(t, fixturePath("text-table"), nil)
	s := e.create(CreateOptions{Name: "mine", InitialPrompt: "go"})
	e.waitItems(s.ID, "the turn end", func(items []Item) bool { return turnEnds(items) == 1 })
	time.Sleep(50 * time.Millisecond)
	if got, _ := e.m.Snapshot().Thread(s.ID); got.Report.Status != ReportNone {
		t.Errorf("report = %+v", got.Report)
	}
}
