// Package request is the queue of what threads asked the app to do and the user has to allow
// first. A sandboxed thread cannot reach the network or write outside its folders, but the
// daemon can, so a command that a thread has the daemon run is asked of the user, and so is
// what speaks for them (internal/command Command.Asks says which calls, docs/PLUGIN-VIEWS.md
// section 4 why).
//
// The thread gets its answer at once: the request waits for the user. It goes on, or ends its
// turn. The user sees the request where Claude's own permission questions are (the thread
// store's appask.go writes it there) and answers it there or with `code-foundry request
// answer`. On yes the store carries out what the request says and nothing else: the row holds
// the resolved command line, folder and arguments, so what the user read is what runs, whatever
// changed since. Then the thread is woken with how it went, or with the user's words.
//
// A request is a row until its thread was told how it ended, so a daemon that stops in between
// goes on where it was: one that waits is shown again, one whose end was not told yet is told.
// What ran when the daemon stopped is not run again, since nobody knows how far it got.
package request

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// Errors of the store. Use errors.Is.
var (
	// ErrNotFound: no request has that id, or it was answered already.
	ErrNotFound = errors.New("no such request")
	// ErrInvalid: the answer does not fit the request.
	ErrInvalid = errors.New("invalid answer")
	// ErrTooMany: the thread has MaxWaiting requests waiting.
	ErrTooMany = errors.New("too many requests wait for the user")
	// ErrClosed: the daemon is stopping.
	ErrClosed = errors.New("the request store is closed")
)

// MaxWaiting is how many requests of one thread can wait at once, so that a thread in a loop
// does not bury the user in cards.
const MaxWaiting = 10

// Ask is one thing that a thread asks for: what the user is shown, and what a yes carries out,
// which is one of Run, Call and Read.
type Ask struct {
	// Thread asks, by calling the command Action.
	Thread string `json:"thread"`
	Action string `json:"action"`
	// Title is the question, and Summary what it is about in one line: "Run brew install jq".
	Title   string `json:"title"`
	Summary string `json:"summary"`
	// Command is the command line that the user is shown, "" when it is about something else.
	Command string `json:"command,omitempty"`
	// Text is what the user reads that is not a command line, drawn as it is (no prompt sign, no
	// shell colours): a thread's first message, the values of settings. "" for none.
	Text string `json:"text,omitempty"`
	// Reason is what the thread says it is for, and Note what comes of a yes.
	Reason string `json:"reason,omitempty"`
	Note   string `json:"note,omitempty"`
	// Allow and Deny are the words on the buttons.
	Allow string `json:"allow"`
	Deny  string `json:"deny"`
	// Danger draws the yes as a warning.
	Danger bool `json:"danger,omitempty"`
	// InThread: the user can also allow the same thing for the rest of the thread.
	InThread bool `json:"inThread,omitempty"`
	// Run is a command line for a terminal of its own.
	Run *Run `json:"run,omitempty"`
	// Call is a command of the app.
	Call *Call `json:"call,omitempty"`
	// Read is a terminal's text, read once (reads.go).
	Read *Read `json:"read,omitempty"`
	// Terminal is what the user is shown of the terminal that Read reads. It is the user's own,
	// so it is in nothing that a thread reads, and not part of what is allowed.
	Terminal *TerminalView `json:"terminal,omitempty"`
}

// Run is a command line as it runs: nothing in it is looked up again.
type Run struct {
	Argv []string `json:"argv"`
	Cwd  string   `json:"cwd"`
	// Project and Worktree are who the terminal belongs to beside the thread.
	Project  string `json:"project,omitempty"`
	Worktree string `json:"worktree,omitempty"`
}

// Call is a command of the app with its arguments, which name what they are about by id or by
// absolute path.
type Call struct {
	Command string            `json:"command"`
	Args    map[string]string `json:"args,omitempty"`
}

// digest is what "allow in this thread" remembers, and what makes two requests the same: what
// is carried out, without the reason and the words around it.
func (a Ask) digest() string {
	b, _ := json.Marshal(struct {
		Action string
		Run    *Run
		Call   *Call
		Read   *Read `json:",omitempty"` // left out, so that what was allowed before stays allowed
	}{a.Action, a.Run, a.Call, a.Read}) // strings always encode, and a map's keys are sorted
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// State is how far a request is.
type State string

// The states of a request.
const (
	// Pending: it waits for the user.
	Pending State = "pending"
	// Running: allowed, and being carried out.
	Running State = "running"
	// Over: its thread is still to be told how it ended.
	Over State = "over"
)

// Request is an Ask in the queue.
type Request struct {
	ID string
	Ask
	State State
	// TerminalID is the terminal that its command runs in, once it does.
	TerminalID string
	// File is where its command's output goes as it prints, "" for none (output.go).
	File      string
	CreatedAt time.Time
}

// AskAgain is what carrying out an allowed request answers when what the user was asked about
// changed before their yes, so that the yes does not cover it: Ask is the question with its new
// words. Nothing was done, and the request waits for the user again; its thread is not told.
type AskAgain struct{ Ask Ask }

func (e *AskAgain) Error() string {
	return "what the user was asked about changed before their yes, so they are asked again"
}

// Changed is published when a request came, went or changed.
type Changed struct{ Thread string }

// Threads is the thread store as the queue uses it.
type Threads interface {
	OpenAppAsk(ctx context.Context, a thread.AppAsk) error
	// ReaskAppAsk puts a, which was answered, before the user again with its new words.
	ReaskAppAsk(ctx context.Context, a thread.AppAsk) error
	SettleAppAsk(ctx context.Context, id string, d thread.Decision)
	TellAppAsk(id string, w thread.AppWake, sent func(context.Context)) error
	AppRunStarted(id, requestID string)
	AppRunEnded(id, requestID string)
}

// Options configures a Store. DB, Threads and Terminals are required.
type Options struct {
	DB        *sql.DB
	Threads   Threads
	Terminals terminal.Store
	Bus       *bus.Bus
	Log       *slog.Logger
	// Env is what a command gets in its environment beside the daemon's: that it is the
	// thread's, so that what it asks of the daemon is the thread asking.
	Env func(thread string) []string
	// Opened, when set, is told of the terminal a command runs in, to give it a tab.
	Opened func(ctx context.Context, thread, terminal string)
	// Invoke runs a command of the app for a thread, as the user allowed it, and returns what
	// it says.
	Invoke func(ctx context.Context, thread string, c Call) (string, error)
	// Recheck, when set, is the question of c put again when what the user's yes was given for
	// has changed since it was asked (AskAgain); nil when the yes still covers it. Answer checks
	// before it carries a yes out, so that the answer says that the question was put again.
	Recheck func(ctx context.Context, thread string, c Call) (*Ask, error)
	// Sandboxed reports whether thread's Claude is in a sandbox, which keeps it from the user's
	// terminals (reads.go). Nil: every thread is.
	Sandboxed func(thread string) bool
	// Output is where each thread has a folder of the whole output that it is told the end of
	// (output.go), "" for none.
	Output string
	Now    func() time.Time
}

// Store is the queue.
type Store struct {
	opts   Options
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	mu     sync.Mutex
	closed bool
	recs   map[string]*rec
	// allowed is what the user allowed for good, by thread and digest.
	allowed map[string]map[string]bool

	// outMu serializes the files of output (output.go).
	outMu sync.Mutex
}

// rec is a request in memory. Guarded by Store.mu.
type rec struct {
	r Request
	// started is closed once its terminal is known, which the terminal's end waits for.
	started chan struct{}
	at      time.Time // when it was carried out
	outcome *outcome
	// out is the file that its command prints to, nil for none (sink.go).
	out *sink
}

// New loads the queue. Nothing of it is shown or told before Restore and Deliver.
func New(ctx context.Context, o Options) (*Store, error) {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = slog.Default()
	}
	s := &Store{opts: o, recs: map[string]*rec{}}
	s.ctx, s.cancel = context.WithCancel(context.WithoutCancel(ctx))
	var err error
	if s.recs, err = loadRequests(ctx, o.DB); err != nil {
		return nil, err
	}
	if s.allowed, err = loadAllowances(ctx, o.DB); err != nil {
		return nil, err
	}
	return s, nil
}

// Restore shows the user again what waited when the daemon stopped.
func (s *Store) Restore(ctx context.Context) {
	for _, r := range s.List("") {
		if r.State != Pending {
			continue
		}
		if err := s.opts.Threads.OpenAppAsk(ctx, r.appAsk()); err != nil {
			s.opts.Log.Info("request withdrawn at start", "request", r.ID, "thread", r.Thread, "err", err)
			s.forget(r.ID)
		}
	}
}

// Deliver tells the threads what the last daemon still owed them. Once wakes can start threads.
func (s *Store) Deliver() {
	s.mu.Lock()
	var owed []string
	for id, x := range s.recs {
		switch x.r.State {
		case Running:
			x.outcome = restarted(x.r)
			x.r.State = Over
			s.saveLocked(x)
		case Over:
		default:
			continue
		}
		owed = append(owed, id)
	}
	s.mu.Unlock()
	slices.Sort(owed)
	for _, id := range owed {
		s.tell(id)
	}
}

// Close stops the queue. What runs stays as it is in the database, for the next daemon.
func (s *Store) Close() {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
	s.cancel()
	s.wg.Wait()
}

// Ask puts a before the user and returns at once. A thread that asks for the same again while
// it waits gets the request that is there. What the user allowed for the thread is carried out
// at once.
func (s *Store) Ask(ctx context.Context, a Ask) (Request, error) {
	digest := a.digest()
	id, err := newID()
	if err != nil {
		return Request{}, err
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return Request{}, ErrClosed
	}
	waiting := 0
	for _, x := range s.recs {
		if x.r.Thread != a.Thread || x.r.State != Pending {
			continue
		}
		if x.r.digest() == digest {
			r := x.r
			s.mu.Unlock()
			return r, nil
		}
		waiting++
	}
	if waiting >= MaxWaiting {
		s.mu.Unlock()
		return Request{}, fmt.Errorf("%w: %d requests of this thread wait already; end your turn, their answers come by themselves", ErrTooMany, waiting)
	}
	x := &rec{r: Request{ID: id, Ask: a, State: Pending, CreatedAt: s.opts.Now().Round(0).Truncate(time.Millisecond)}, started: make(chan struct{})}
	if a.Run != nil {
		x.r.File = s.outputPath(a.Thread, id)
	}
	allowed := a.InThread && s.allowed[a.Thread][digest]
	if allowed {
		x.r.State = Running
	}
	// The row first: a request that is shown is always in the queue, also after a crash.
	if err := insertRequest(ctx, s.opts.DB, x.r); err != nil {
		s.mu.Unlock()
		return Request{}, err
	}
	s.recs[id] = x
	r := x.r
	s.mu.Unlock()
	if allowed {
		s.opts.Log.Info("request allowed for the thread already", "request", id, "thread", a.Thread, "action", a.Action)
		s.carryOut(x)
	} else {
		if err := s.opts.Threads.OpenAppAsk(ctx, r.appAsk()); err != nil {
			s.forget(id)
			return Request{}, err
		}
		s.opts.Log.Info("request waits for the user", "request", id, "thread", a.Thread, "action", a.Action)
	}
	s.changed(a.Thread)
	return s.get(id, r), nil
}

// get is request id as it is now, r when it is over and gone.
func (s *Store) get(id string, r Request) Request {
	s.mu.Lock()
	defer s.mu.Unlock()
	if x, ok := s.recs[id]; ok {
		return x.r
	}
	return r
}

// Answer is the user's answer to request id. It returns once the answer is recorded; what it
// allows is carried out in the background.
func (s *Store) Answer(ctx context.Context, id string, d thread.Decision) (Request, error) {
	id = thread.AppRequestID(id)
	if d.Allow {
		if r, again := s.recheck(ctx, id); again {
			return r, nil
		}
	}
	s.mu.Lock()
	x, ok := s.recs[id]
	switch {
	case s.closed:
		s.mu.Unlock()
		return Request{}, ErrClosed
	case !ok || x.r.State != Pending:
		s.mu.Unlock()
		return Request{}, fmt.Errorf("%w: %s waits for no answer (code-foundry request list)", ErrNotFound, id)
	case d.Allow && d.ForSession && !x.r.InThread:
		s.mu.Unlock()
		return Request{}, fmt.Errorf("%w: this can only be allowed once", ErrInvalid)
	}
	x.r.State = Running
	if !d.Allow {
		x.outcome = refused(x.r, d.Message)
		x.r.State = Over
	}
	if err := s.saveLocked(x); err != nil {
		// Not on record, so a restart would ask again: nothing may run on it.
		x.r.State, x.outcome = Pending, nil
		s.mu.Unlock()
		return Request{}, err
	}
	if d.Allow && d.ForSession {
		s.allowLocked(ctx, x.r.Thread, x.r.digest())
	}
	r := x.r
	s.mu.Unlock()
	s.opts.Threads.SettleAppAsk(ctx, id, d)
	s.opts.Log.Info("request answered", "request", id, "thread", r.Thread, "action", r.Action, "allow", d.Allow, "in_thread", d.ForSession)
	if d.Allow {
		s.carryOut(x)
	} else {
		s.tell(id)
	}
	s.changed(r.Thread)
	return r, nil
}

// recheck puts request id before the user again, in place of carrying out their yes, when what
// it asked about has changed since (Options.Recheck): it reports whether it did, with the request
// as it waits now. Carrying it out checks once more (AskAgain), for a change in between.
func (s *Store) recheck(ctx context.Context, id string) (Request, bool) {
	if s.opts.Recheck == nil {
		return Request{}, false
	}
	s.mu.Lock()
	x, ok := s.recs[id]
	if s.closed || !ok || x.r.State != Pending || x.r.Call == nil {
		s.mu.Unlock()
		return Request{}, false
	}
	r := x.r
	s.mu.Unlock()
	a, err := s.opts.Recheck(ctx, r.Thread, *r.Call)
	if err != nil || a == nil {
		return Request{}, false // carrying it out says what is wrong
	}
	s.reask(x, *a)
	s.mu.Lock()
	defer s.mu.Unlock()
	return x.r, s.recs[id] == x
}

// AnswerAppAsk implements thread.AppAskHooks.
func (s *Store) AnswerAppAsk(ctx context.Context, id string, d thread.Decision) error {
	_, err := s.Answer(ctx, id, d)
	switch {
	case errors.Is(err, ErrNotFound):
		return fmt.Errorf("%w: %v", thread.ErrNotFound, err)
	case errors.Is(err, ErrInvalid):
		return fmt.Errorf("%w: %v", thread.ErrInvalidArgument, err)
	}
	return err
}

// DropAppAsks implements thread.AppAskHooks: thread is being archived or removed. The command
// that runs for it goes with the thread's other terminals, and wakes nobody. The files of what
// it was told go too.
func (s *Store) DropAppAsks(ctx context.Context, thread string) {
	s.mu.Lock()
	n := 0
	for id, x := range s.recs {
		if x.r.Thread == thread {
			delete(s.recs, id)
			n++
		}
	}
	had := len(s.allowed[thread]) > 0
	delete(s.allowed, thread)
	s.mu.Unlock()
	s.dropOutput(thread)
	if n == 0 && !had {
		return
	}
	if err := dropThread(context.WithoutCancel(ctx), s.opts.DB, thread); err != nil {
		s.opts.Log.Error("drop a thread's requests", "thread", thread, "err", err)
	}
	s.changed(thread)
}

// List is what waits or runs, oldest first: thread's, or every thread's for "".
func (s *Store) List(thread string) []Request {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []Request
	for _, x := range s.recs {
		if x.r.State != Over && (thread == "" || x.r.Thread == thread) {
			out = append(out, x.r)
		}
	}
	slices.SortFunc(out, func(a, b Request) int {
		if c := a.CreatedAt.Compare(b.CreatedAt); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	return out
}

// Bus is where Changed is published.
func (s *Store) Bus() *bus.Bus { return s.opts.Bus }

func (s *Store) changed(thread string) { bus.Publish(s.opts.Bus, Changed{Thread: thread}) }

// allowLocked remembers digest for thread. Callers hold s.mu.
func (s *Store) allowLocked(ctx context.Context, thread, digest string) {
	if s.allowed[thread] == nil {
		s.allowed[thread] = map[string]bool{}
	}
	s.allowed[thread][digest] = true
	if err := insertAllowance(context.WithoutCancel(ctx), s.opts.DB, thread, digest, s.opts.Now()); err != nil {
		s.opts.Log.Error("remember what is allowed in a thread", "thread", thread, "err", err) // asked again after a restart
	}
}

// saveLocked writes x's row. Callers hold s.mu.
func (s *Store) saveLocked(x *rec) error {
	if err := updateRequest(context.WithoutCancel(s.ctx), s.opts.DB, x); err != nil {
		s.opts.Log.Error("save a request", "request", x.r.ID, "err", err)
		return err
	}
	return nil
}

// forget removes request id.
func (s *Store) forget(id string) {
	s.mu.Lock()
	x, ok := s.recs[id]
	delete(s.recs, id)
	s.mu.Unlock()
	if err := deleteRequest(context.WithoutCancel(s.ctx), s.opts.DB, id); err != nil {
		s.opts.Log.Error("forget a request", "request", id, "err", err)
	}
	if ok {
		s.changed(x.r.Thread)
	}
}

// appAsk is r for the thread store to show.
func (r Request) appAsk() thread.AppAsk {
	out := thread.AppAsk{ID: r.ID, ThreadID: r.Thread, At: r.CreatedAt, Title: r.Title, Command: r.Command, Text: r.Text, Reason: r.Reason,
		App: thread.AppRequest{Action: r.Action, Summary: r.Summary, Note: r.Note, Allow: r.Allow, Deny: r.Deny, Danger: r.Danger, InThread: r.InThread}}
	if t := r.Terminal; t != nil {
		out.App.Terminal = &thread.AppTerminal{Name: t.Name, Folder: t.Folder, Command: t.Command, Tail: slices.Clone(t.Tail)}
	}
	return out
}

func newID() (string, error) {
	b := make([]byte, 5)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("request id: %w", err)
	}
	return thread.AppRequestPrefix + hex.EncodeToString(b), nil
}
