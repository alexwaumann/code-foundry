package request

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/terminal/terminaltest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

// threads is a thread store that takes note of what it is told.
type threads struct {
	mu      sync.Mutex
	open    map[string]thread.AppAsk
	settled map[string]thread.Decision
	told    []thread.AppWake
	runs    int
	reasked int
	// hold keeps what is told from reaching Claude, as when the daemon stops first.
	hold bool
	// gone: the thread was archived meanwhile.
	gone bool
	// sending are the wakes on their way to Claude. Each deletes its row, so a test's database
	// closes only after them.
	sending sync.WaitGroup
}

func (f *threads) OpenAppAsk(_ context.Context, a thread.AppAsk) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.gone {
		return thread.ErrFailedPrecondition
	}
	f.open[a.ID] = a
	return nil
}

func (f *threads) ReaskAppAsk(_ context.Context, a thread.AppAsk) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.gone {
		return thread.ErrFailedPrecondition
	}
	f.open[a.ID] = a
	f.reasked++
	return nil
}

func (f *threads) SettleAppAsk(_ context.Context, id string, d thread.Decision) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.open, id)
	f.settled[id] = d
}

func (f *threads) TellAppAsk(_ string, w thread.AppWake, sent func(context.Context)) error {
	f.mu.Lock()
	f.told = append(f.told, w)
	hold := f.hold
	f.mu.Unlock()
	if !hold {
		f.sending.Go(func() { sent(context.Background()) })
	}
	return nil
}

func (f *threads) AppRunStarted(string, string) { f.mu.Lock(); f.runs++; f.mu.Unlock() }
func (f *threads) AppRunEnded(string, string)   {}

func (f *threads) wakes() []thread.AppWake {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.told)
}

type env struct {
	*Store
	t         *testing.T
	db        *sql.DB
	threads   *threads
	terminals *terminaltest.Fake
	calls     []Call
	callErr   error
	// recheck is the question put again for every yes (Options.Recheck); nil: none.
	recheck *Ask
	cwd     string
}

func newEnv(t *testing.T) *env {
	t.Helper()
	cwd, err := filepath.EvalSymlinks(t.TempDir()) // as the command resolves a folder before it asks
	if err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, db: dbtest.Open(t), terminals: terminaltest.New(bus.New()), cwd: cwd}
	for _, id := range []string{"s-1", "s-2"} {
		if _, err := e.db.Exec(`INSERT INTO threads (id, worktree_path, created_at, state) VALUES (?, '/w', 0, 0)`, id); err != nil {
			t.Fatal(err)
		}
	}
	e.start()
	return e
}

// start opens a store on the database, as a daemon that starts does.
func (e *env) start() {
	e.t.Helper()
	e.threads = &threads{open: map[string]thread.AppAsk{}, settled: map[string]thread.Decision{}}
	var err error
	e.Store, err = New(e.t.Context(), Options{
		DB: e.db, Threads: e.threads, Terminals: e.terminals, Bus: bus.New(),
		Env: func(id string) []string { return []string{"THREAD=" + id} },
		Invoke: func(_ context.Context, _ string, c Call) (string, error) {
			e.calls = append(e.calls, c)
			return "done it", e.callErr
		},
		Recheck: func(context.Context, string, Call) (*Ask, error) { return e.recheck, nil },
	})
	if err != nil {
		e.t.Fatal(err)
	}
	store, sending := e.Store, &e.threads.sending
	e.t.Cleanup(func() { store.Close(); sending.Wait() })
}

func (e *env) run(line string) Ask {
	return Ask{Thread: "s-1", Action: "terminal.new", Title: "Run it?", Summary: "Run " + line, Command: line, Allow: "Run once", Deny: "Deny", InThread: true,
		Run: &Run{Argv: []string{"/bin/zsh", "-lc", line}, Cwd: e.cwd, Project: "p"}}
}

func (e *env) ask(a Ask) Request {
	e.t.Helper()
	r, err := e.Ask(e.t.Context(), a)
	if err != nil {
		e.t.Fatal(err)
	}
	return r
}

func (e *env) answer(id string, d thread.Decision) {
	e.t.Helper()
	if _, err := e.Answer(e.t.Context(), id, d); err != nil {
		e.t.Fatal(err)
	}
}

// started waits for the command of request id to run, and returns its terminal.
func (e *env) started(id string) terminal.Terminal {
	e.t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(time.Millisecond) {
		for _, term := range e.terminals.List(e.t.Context()) {
			if term.Labels[termlabel.Request] == id {
				return term
			}
		}
	}
	e.t.Fatalf("no terminal for %s", id)
	return terminal.Terminal{}
}

// told waits for the n-th wake.
func (e *env) told(n int) thread.AppWake {
	e.t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(time.Millisecond) {
		if w := e.threads.wakes(); len(w) >= n {
			return w[n-1]
		}
	}
	e.t.Fatalf("%d wakes, want %d", len(e.threads.wakes()), n)
	return thread.AppWake{}
}

// rows is how many requests the database holds.
func (e *env) rows() (n int) {
	e.t.Helper()
	if err := e.db.QueryRow(`SELECT COUNT(*) FROM requests`).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func (e *env) noRows() {
	e.t.Helper()
	for deadline := time.Now().Add(5 * time.Second); e.rows() > 0; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			e.t.Fatalf("%d requests are still in the database", e.rows())
		}
	}
}

func has(t *testing.T, what, text string, want ...string) {
	t.Helper()
	for _, w := range want {
		if !strings.Contains(text, w) {
			t.Errorf("%s does not say %q:\n%s", what, w, text)
		}
	}
}

func TestAllowedCommandRunsAsShown(t *testing.T) {
	e := newEnv(t)
	r := e.ask(e.run("make release"))
	if r.State != Pending || len(e.terminals.List(t.Context())) != 0 {
		t.Fatalf("it is %s before the user said anything", r.State)
	}
	if a := e.threads.open[r.ID]; a.Command != "make release" || a.App.Allow != "Run once" || !a.App.InThread {
		t.Errorf("the user is shown %+v", a)
	}
	e.answer(r.ID, thread.Decision{Allow: true})
	term := e.started(r.ID)
	spec, _ := e.terminals.Spec(term.ID)
	if !slices.Equal(spec.Argv, []string{"/bin/zsh", "-lc", "make release"}) || spec.Cwd != e.cwd || !slices.Contains(spec.Env, "THREAD=s-1") {
		t.Errorf("it runs %q in %s with %q", spec.Argv, spec.Cwd, spec.Env)
	}
	if !termlabel.IsCommand(term.Labels) || term.Labels[termlabel.Thread] != "s-1" || term.Labels[termlabel.Title] != "make release" {
		t.Errorf("labels = %v", term.Labels)
	}
	_ = e.terminals.Emit(term.ID, []byte("compiled\nshipped\n"))
	_ = e.terminals.Exit(term.ID, 3)
	w := e.told(1)
	has(t, "the title", w.Title, "exit code 3", "make release")
	has(t, "the body", w.Body, r.ID, "> compiled", "> shipped")
	if w.Payload.(wakePayload).ExitCode == nil || *w.Payload.(wakePayload).ExitCode != 3 {
		t.Errorf("payload = %+v", w.Payload)
	}
	e.noRows()
	if got := e.List(""); len(got) != 0 {
		t.Errorf("still listed: %+v", got)
	}
}

func TestDeniedRequest(t *testing.T) {
	e := newEnv(t)
	r := e.ask(e.run("make release"))
	e.answer(r.ID, thread.Decision{Message: "use the staging one\nplease"})
	w := e.told(1)
	has(t, "the title", w.Title, "said no", "make release")
	has(t, "the body", w.Body, "> use the staging one", "> please")
	if len(e.terminals.List(t.Context())) != 0 {
		t.Error("it ran")
	}
	if _, err := e.Answer(t.Context(), r.ID, thread.Decision{Allow: true}); !errors.Is(err, ErrNotFound) {
		t.Errorf("a yes after the no: %v", err)
	}
}

func TestSameRequestWaitsOnce(t *testing.T) {
	e := newEnv(t)
	first := e.ask(e.run("make"))
	again := e.run("make")
	again.Reason = "said in other words"
	if r := e.ask(again); r.ID != first.ID {
		t.Errorf("the same command got another request %s", r.ID)
	}
	other := e.run("make")
	other.Thread = "s-2"
	if r := e.ask(other); r.ID == first.ID {
		t.Error("another thread's request is this thread's")
	}
	for i := range MaxWaiting - 1 {
		e.ask(e.run(fmt.Sprint("make ", i)))
	}
	if _, err := e.Ask(t.Context(), e.run("one more")); !errors.Is(err, ErrTooMany) {
		t.Errorf("the one after %d: %v", MaxWaiting, err)
	}
}

func TestAllowedInThread(t *testing.T) {
	e := newEnv(t)
	r := e.ask(e.run("make"))
	e.answer(r.ID, thread.Decision{Allow: true, ForSession: true})
	_ = e.terminals.Exit(e.started(r.ID).ID, 0)
	e.told(1)
	e.start() // it holds over a restart
	if r := e.ask(e.run("make")); r.State != Running {
		t.Errorf("the same command is %s, want it to run", r.State)
	}
	if r := e.ask(e.run("make install")); r.State != Pending {
		t.Errorf("another command is %s", r.State)
	}
	here := e.run("make")
	here.Run.Cwd = t.TempDir()
	if r := e.ask(here); r.State != Pending {
		t.Errorf("the same command in another folder is %s", r.State)
	}
	theirs := e.run("make")
	theirs.Thread = "s-2"
	if r := e.ask(theirs); r.State != Pending {
		t.Errorf("another thread's is %s", r.State)
	}
	e.DropAppAsks(t.Context(), "s-1")
	if r := e.ask(e.run("make")); r.State != Pending {
		t.Errorf("after the thread was archived it is %s", r.State)
	}
}

func TestOnceOnly(t *testing.T) {
	e := newEnv(t)
	a := Ask{Thread: "s-1", Action: "project.remove", Title: "Remove it?", Summary: "Remove it", Call: &Call{Command: "project.remove", Args: map[string]string{"project": "p"}}}
	r := e.ask(a)
	if _, err := e.Answer(t.Context(), r.ID, thread.Decision{Allow: true, ForSession: true}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("allowed for the thread: %v", err)
	}
	e.answer(r.ID, thread.Decision{Allow: true})
	has(t, "the wake", e.told(1).Title+e.told(1).Body, "Done: Remove it", "> done it")
	if len(e.calls) != 1 || e.calls[0].Command != "project.remove" || e.calls[0].Args["project"] != "p" {
		t.Errorf("calls = %+v", e.calls)
	}
	e.callErr = errors.New("no project p")
	e.answer(e.ask(a).ID, thread.Decision{Allow: true})
	has(t, "the wake", e.told(2).Title+e.told(2).Body, "failed", "no project p")
}

// A yes that came after what it was about had changed puts the question again with its new
// words: the request waits for the user again, kept so over a restart, and its thread is told
// nothing until a yes carries it out.
func TestAskedAgain(t *testing.T) {
	e := newEnv(t)
	a := Ask{Thread: "s-1", Action: "app.restart", Title: "Restart Code Foundry?", Summary: "Restart Code Foundry", Note: "The unsaved text of ~/a.go is lost.",
		Allow: "Restart", Deny: "Deny", Call: &Call{Command: "app.restart", Args: map[string]string{"asked-unsaved": `["/a.go"]`}}}
	r := e.ask(a)
	fresh := a
	fresh.Note = "The unsaved text of 2 files (~/a.go, ~/b.go) is lost."
	fresh.Call = &Call{Command: "app.restart", Args: map[string]string{"asked-unsaved": `["/a.go","/b.go"]`}}
	e.callErr = &AskAgain{Ask: fresh}
	e.answer(r.ID, thread.Decision{Allow: true})
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(time.Millisecond) {
		if q := e.List("s-1"); len(q) == 1 && q[0].State == Pending {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("not asked again: %+v", e.List("s-1"))
		}
	}
	e.threads.mu.Lock()
	shown, reasked := e.threads.open[r.ID], e.threads.reasked
	e.threads.mu.Unlock()
	if reasked != 1 || shown.App.Note != fresh.Note {
		t.Errorf("asked again %d times, showing %q", reasked, shown.App.Note)
	}
	if w := e.threads.wakes(); len(w) != 0 {
		t.Errorf("the thread was told %+v", w)
	}

	e.Close()
	e.start()
	e.Restore(t.Context())
	if q := e.List("s-1"); len(q) != 1 || q[0].Note != fresh.Note || q[0].Call.Args["asked-unsaved"] != `["/a.go","/b.go"]` {
		t.Fatalf("after a restart: %+v", q)
	}
	e.callErr = nil
	e.answer(r.ID, thread.Decision{Allow: true})
	has(t, "the wake", e.told(1).Title+e.told(1).Body, "Done: Restart Code Foundry")
	if got := e.calls[len(e.calls)-1].Args["asked-unsaved"]; got != `["/a.go","/b.go"]` {
		t.Errorf("the second yes carried out %q", got)
	}
}

// A yes that comes after what it was about had changed is not carried out: the question is put
// again before the answer returns, so that the answer can say so, and the thread is told nothing.
func TestAskedAgainBeforeTheYesIsCarriedOut(t *testing.T) {
	e := newEnv(t)
	a := Ask{Thread: "s-1", Action: "app.restart", Title: "Restart Code Foundry?", Summary: "Restart Code Foundry", Note: "The unsaved text of ~/a.go is lost.",
		Allow: "Restart", Deny: "Deny", Call: &Call{Command: "app.restart", Args: map[string]string{"asked-unsaved": `["/a.go"]`}}}
	r := e.ask(a)
	fresh := a
	fresh.Note = "The unsaved text of 2 files (~/a.go, ~/b.go) is lost."
	fresh.Call = &Call{Command: "app.restart", Args: map[string]string{"asked-unsaved": `["/a.go","/b.go"]`}}
	e.recheck = &fresh
	got, err := e.Answer(t.Context(), r.ID, thread.Decision{Allow: true})
	if err != nil || got.State != Pending || got.Note != fresh.Note {
		t.Fatalf("the answer: %+v, %v", got, err)
	}
	e.threads.mu.Lock()
	shown, reasked := e.threads.open[r.ID], e.threads.reasked
	e.threads.mu.Unlock()
	if reasked != 1 || shown.App.Note != fresh.Note {
		t.Errorf("asked again %d times, showing %q", reasked, shown.App.Note)
	}
	if len(e.calls) != 0 || len(e.threads.wakes()) != 0 {
		t.Errorf("carried out %+v, told %+v", e.calls, e.threads.wakes())
	}
	if q := e.List("s-1"); len(q) != 1 || q[0].State != Pending || q[0].Call.Args["asked-unsaved"] != `["/a.go","/b.go"]` {
		t.Fatalf("the queue: %+v", q)
	}

	e.recheck = nil
	e.answer(r.ID, thread.Decision{Allow: true})
	has(t, "the wake", e.told(1).Title+e.told(1).Body, "Done: Restart Code Foundry")
}

// A daemon that stops in between goes on where it was, and runs nothing twice.
func TestRestart(t *testing.T) {
	e := newEnv(t)
	waits := e.ask(e.run("make a"))
	runs := e.ask(e.run("make b"))
	e.answer(runs.ID, thread.Decision{Allow: true})
	term := e.started(runs.ID)
	untold := e.ask(e.run("make c"))
	e.threads.hold = true
	e.answer(untold.ID, thread.Decision{Message: "no"})
	e.told(1)
	e.Close()
	_ = e.terminals.Exit(term.ID, 129) // its terminal goes with the daemon
	before := len(e.terminals.List(t.Context()))

	e.start()
	e.Restore(t.Context())
	if a, ok := e.threads.open[waits.ID]; !ok || len(e.threads.open) != 1 || a.Command != "make a" {
		t.Errorf("shown after the restart: %+v", e.threads.open)
	}
	e.Deliver()
	var titles []string
	for i := range 2 {
		titles = append(titles, e.told(i+1).Title)
	}
	slices.Sort(titles)
	has(t, "the wakes", strings.Join(titles, "\n"), "The app stopped while this was being done: Run make b", "The user said no: Run make c")
	e.answer(waits.ID, thread.Decision{Allow: true})
	e.started(waits.ID)
	if n := len(e.terminals.List(t.Context())); n != before+1 {
		t.Errorf("%d terminals, want the one of the request that waited more than %d", n, before)
	}
}

func TestArchivedThread(t *testing.T) {
	e := newEnv(t)
	waits := e.ask(e.run("make a"))
	runs := e.ask(e.run("make b"))
	e.answer(runs.ID, thread.Decision{Allow: true})
	term := e.started(runs.ID)
	e.DropAppAsks(t.Context(), "s-1")
	if n := e.rows(); n != 0 || len(e.List("")) != 0 {
		t.Errorf("%d rows, listed %v", n, e.List(""))
	}
	if _, err := e.Answer(t.Context(), waits.ID, thread.Decision{Allow: true}); !errors.Is(err, ErrNotFound) {
		t.Errorf("answered all the same: %v", err)
	}
	_ = e.terminals.Exit(term.ID, 0)
	time.Sleep(20 * time.Millisecond)
	if w := e.threads.wakes(); len(w) != 0 {
		t.Errorf("it is woken: %+v", w)
	}
	e.threads.gone = true
	if _, err := e.Ask(t.Context(), e.run("make c")); err == nil || e.rows() != 0 {
		t.Errorf("an archived thread asks: %v, %d rows", err, e.rows())
	}
}

func TestCommandThatCannotStart(t *testing.T) {
	e := newEnv(t)
	a := e.run("make")
	a.Run.Cwd += "/gone"
	e.answer(e.ask(a).ID, thread.Decision{Allow: true})
	has(t, "the wake", e.told(1).Title+e.told(1).Body, "failed", "its folder", "not there any more")
	if len(e.terminals.List(t.Context())) != 0 {
		t.Error("it ran somewhere else")
	}
}

// A thread can put a link in the place of the folder that the user read, between the question
// and the yes.
func TestFolderSwappedForALink(t *testing.T) {
	e := newEnv(t)
	shown := filepath.Join(e.cwd, "sub")
	if err := os.Mkdir(shown, 0o700); err != nil {
		t.Fatal(err)
	}
	a := e.run("make clean")
	a.Run.Cwd = shown
	r := e.ask(a)
	if err := errors.Join(os.Remove(shown), os.Symlink(t.TempDir(), shown)); err != nil {
		t.Fatal(err)
	}
	e.answer(r.ID, thread.Decision{Allow: true})
	has(t, "the wake", e.told(1).Title+e.told(1).Body, "failed", "is a link to", "somewhere else than the user read")
	if len(e.terminals.List(t.Context())) != 0 {
		t.Error("it ran in the folder that the link leads to")
	}
}

func TestChangedIsPublished(t *testing.T) {
	e := newEnv(t)
	sub := bus.Subscribe[Changed](e.Bus(), 8)
	defer sub.Close()
	r := e.ask(e.run("make"))
	if c := <-sub.C(); c.Thread != "s-1" {
		t.Errorf("asked: %+v", c)
	}
	e.answer(r.ID, thread.Decision{})
	if c := <-sub.C(); c.Thread != "s-1" {
		t.Errorf("answered: %+v", c)
	}
}
