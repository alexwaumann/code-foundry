package request

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

// shell is a terminal of the user's that has printed text.
func (e *env) shell(text string) terminal.Terminal {
	e.t.Helper()
	t, err := e.terminals.Create(e.t.Context(), terminal.Spec{Argv: []string{"/bin/zsh", "-l"}, Cwd: e.cwd, Labels: termlabel.Shell("s-1", "p", e.cwd)})
	if err != nil {
		e.t.Fatal(err)
	}
	if err := e.terminals.Emit(t.ID, []byte(text)); err != nil {
		e.t.Fatal(err)
	}
	if err := e.terminals.SetFacts(t.ID, e.cwd, "", "make release"); err != nil {
		e.t.Fatal(err)
	}
	t, err = e.terminals.Get(e.t.Context(), t.ID)
	if err != nil {
		e.t.Fatal(err)
	}
	return t
}

func (e *env) readAsk(thread, id string) *Ask {
	e.t.Helper()
	a, err := e.ReadAsk(e.t.Context(), thread, id)
	if err != nil {
		e.t.Fatal(err)
	}
	if a != nil {
		a.Thread, a.Reason = thread, "to see why it failed"
	}
	return a
}

func TestReadOnce(t *testing.T) {
	e := newEnv(t)
	term := e.shell("$ make release\nbuilding\nrelease: tag v1.0.0 already exists\n")
	a := e.readAsk("s-1", term.ID)
	if a == nil {
		t.Fatal("a sandboxed thread reads the user's terminal without asking")
	}
	if v := a.Terminal; v == nil || v.Name != "zsh" || v.Command != "make release" || strings.Join(v.Tail, "|") != "$ make release|building|release: tag v1.0.0 already exists" {
		t.Errorf("the card shows %+v", v)
	}
	has(t, "the note", a.Note, "once: 3 lines")
	r := e.ask(*a)
	shown := e.threads.open[r.ID]
	if shown.App.Terminal == nil || shown.Command != "" || shown.App.Action != ReadAction {
		t.Errorf("the user is shown %+v", shown)
	}
	_ = e.terminals.Emit(term.ID, []byte("and more since\n"))
	e.answer(r.ID, thread.Decision{Allow: true})
	w := e.told(1)
	has(t, "the wake", w.Body, "once", "release: tag v1.0.0 already exists", "and more since", "ask again")
	if got := e.readAsk("s-1", term.ID); got == nil {
		t.Error("once lets the thread read the terminal again")
	}
}

func TestReadsFreely(t *testing.T) {
	e := newEnv(t)
	sandboxed := map[string]bool{"s-1": true}
	e.opts.Sandboxed = func(id string) bool { return sandboxed[id] }
	user := e.shell("secret\n")
	r := e.ask(e.run("make test"))
	e.answer(r.ID, thread.Decision{Allow: true})
	own := e.started(r.ID)
	for _, tc := range []struct {
		name, thread string
		t            terminal.Terminal
		want         bool
	}{
		{"the user's terminal", "s-1", user, false},
		{"its own command's", "s-1", own, true},
		{"another thread's command", "s-3", own, true}, // s-3 is in no sandbox
		{"an agent of no thread", "", own, false},
		{"a thread in no sandbox", "s-2", user, true},
	} {
		if got := e.ReadsFreely(tc.thread, tc.t); got != tc.want {
			t.Errorf("%s: ReadsFreely = %v, want %v", tc.name, got, tc.want)
		}
	}
	sandboxed["s-2"] = true
	if e.ReadsFreely("s-2", own) {
		t.Error("a sandboxed thread reads another thread's command")
	}
}

func TestReadAllowedInThread(t *testing.T) {
	e := newEnv(t)
	term := e.shell("one\n")
	other := e.shell("two\n")
	r := e.ask(*e.readAsk("s-1", term.ID))
	e.answer(r.ID, thread.Decision{Allow: true, ForSession: true})
	has(t, "the wake", e.told(1).Body, "for the rest of this thread", "terminal text "+term.ID+" --watch")
	if !e.ReadsFreely("s-1", term) || e.readAsk("s-1", term.ID) != nil {
		t.Error("allowed in the thread, the read still asks")
	}
	if e.ReadsFreely("s-1", other) || e.ReadsFreely("s-2", term) {
		t.Error("allowed in the thread, another terminal or thread reads freely too")
	}
	e.Close()
	e.start() // what is allowed outlives the daemon
	if !e.ReadsFreely("s-1", term) {
		t.Error("the allowance is gone after a restart")
	}
}

// The digest of what was allowed before reads were asked for is the same, so that nothing that
// the user allowed in a thread asks again.
func TestDigestOfOldAsks(t *testing.T) {
	e := newEnv(t)
	a := e.run("make release")
	b, _ := json.Marshal(struct {
		Action string
		Run    *Run
		Call   *Call
	}{a.Action, a.Run, a.Call})
	sum := sha256.Sum256(b)
	if got := a.digest(); got != hex.EncodeToString(sum[:]) {
		t.Errorf("digest = %s, which an allowance of before does not match", got)
	}
}

func TestOutputFiles(t *testing.T) {
	old := maxOutput
	maxOutput = 1500 // two files of 60 lines, not three
	t.Cleanup(func() { maxOutput = old })
	e := newEnv(t)
	e.opts.Output = t.TempDir()
	long := func(tag string) string {
		var b strings.Builder
		for i := range 60 {
			fmt.Fprintf(&b, "%s line %d\n", tag, i)
		}
		return b.String()
	}
	read := func(tag string) (Request, string) {
		t.Helper()
		term := e.shell(long(tag))
		r := e.ask(*e.readAsk("s-1", term.ID))
		n := len(e.threads.wakes())
		e.answer(r.ID, thread.Decision{Allow: true})
		return r, e.told(n + 1).Body
	}
	r1, body := read("a")
	file := filepath.Join(e.opts.Output, "s-1", r1.ID+".txt")
	has(t, "the wake", body, "a line 59", "All of it is in "+file)
	if b, err := os.ReadFile(file); err != nil || !strings.HasPrefix(string(b), "a line 0\n") || !strings.HasSuffix(string(b), "a line 59\n") {
		t.Fatalf("the file has %q (%v)", b, err)
	}
	if fi, err := os.Stat(filepath.Dir(file)); err != nil || fi.Mode().Perm() != 0o700 {
		t.Errorf("the thread's folder is %v (%v)", fi.Mode(), err)
	}
	r2, _ := read("b")
	r3, _ := read("c")
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Error("the oldest file is kept past the limit")
	}
	for _, r := range []Request{r2, r3} {
		if _, err := os.Stat(filepath.Join(e.opts.Output, "s-1", r.ID+".txt")); err != nil {
			t.Errorf("a newer file is gone: %v", err)
		}
	}
	e.DropAppAsks(t.Context(), "s-1")
	if _, err := os.Stat(filepath.Join(e.opts.Output, "s-1")); !os.IsNotExist(err) {
		t.Error("the thread's files outlive its archive")
	}
}

func TestEndOf(t *testing.T) {
	for _, tc := range []struct{ text, want string }{
		{"short\n", "short\n"},
		{"first\nsecond\nthird\n", "third\n"},
		{"ééééé", "ééé"}, // no line to start at: not in the middle of a character
	} {
		if got := endOf(tc.text, 7); got != tc.want {
			t.Errorf("endOf(%q) = %q, want %q", tc.text, got, tc.want)
		}
	}
}

// A thread whose output folder was made into a link is not written through it.
func TestOutputFolderIsNotALink(t *testing.T) {
	e := newEnv(t)
	e.opts.Output = t.TempDir()
	elsewhere := t.TempDir()
	if err := os.Symlink(elsewhere, filepath.Join(e.opts.Output, "s-1")); err != nil {
		t.Fatal(err)
	}
	term := e.shell(strings.Repeat("x\n", 100))
	r := e.ask(*e.readAsk("s-1", term.ID))
	e.answer(r.ID, thread.Decision{Allow: true})
	if body := e.told(1).Body; strings.Contains(body, "All of it is in") {
		t.Errorf("the wake names a file through the link:\n%s", body)
	}
	if entries, _ := os.ReadDir(elsewhere); len(entries) > 0 {
		t.Errorf("written through the link: %v", entries)
	}
}
