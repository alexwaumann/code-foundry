package request

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
	"github.com/alexwaumann/code-foundry/internal/textend"
)

// Carrying out what was allowed, and telling the thread.

// A command's terminal is wider than the usual 80 columns, since programs cut their lines to it
// and a thread reads them. The tab that shows it sets its own size.
const (
	runCols = 120
	runRows = 40
)

// startTimeout bounds starting a command's terminal, readTimeout reading what it printed.
const (
	startTimeout = 30 * time.Second
	readTimeout  = 30 * time.Second
)

// carryOut does what x says, in the background.
func (s *Store) carryOut(x *rec) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.recs[x.r.ID] != x {
		return // the next daemon says that it was cut off
	}
	x.at = s.opts.Now()
	r := x.r
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		switch {
		case r.Run != nil:
			s.run(x, r)
			return
		case r.Read != nil:
			s.read(x, r)
			return
		}
		msg, err := s.opts.Invoke(s.ctx, r.Thread, *r.Call)
		if s.ctx.Err() != nil {
			return
		}
		if again, ok := errors.AsType[*AskAgain](err); ok {
			s.reask(x, again.Ask)
			return
		}
		s.end(x, called(r, msg, err))
	}()
}

// run starts r's command in a terminal of its own.
func (s *Store) run(x *rec, r Request) {
	defer close(x.started)
	// What it prints goes to its file as it prints, and the end is heard, on the terminal's own
	// goroutine, which must not wait.
	var out *sink
	observe := func(_ string, ev terminal.ObserveEvent) {
		if ev.Output != nil && out != nil {
			out.Write(ev.Output)
		}
		if ev.Exited != nil {
			go s.ended(x, ev.Exited.Code)
		}
	}
	ctx, cancel := context.WithTimeout(s.ctx, startTimeout)
	defer cancel()
	// An empty or missing folder would start it in the home folder, and one that a link took the
	// place of somewhere else: neither is what the user read. The thread can make such a link in
	// its own folders. What is left is a race with a swap between here and the start.
	if fi, err := os.Stat(r.Run.Cwd); err != nil || !fi.IsDir() {
		s.end(x, called(r, "", fmt.Errorf("its folder %s is not there any more", r.Run.Cwd)))
		return
	}
	if real, err := filepath.EvalSymlinks(r.Run.Cwd); err != nil || real != r.Run.Cwd {
		s.end(x, called(r, "", fmt.Errorf("its folder %s is a link to %s now, so it would run somewhere else than the user read", r.Run.Cwd, real)))
		return
	}
	var env []string
	if s.opts.Env != nil {
		env = s.opts.Env(r.Thread)
	}
	out = s.startSink(r)
	t, err := s.opts.Terminals.Create(ctx, terminal.Spec{
		Argv: r.Run.Argv, Cwd: r.Run.Cwd, Env: env, Cols: runCols, Rows: runRows,
		Labels:   termlabel.CommandTerminal(r.Thread, r.Run.Project, r.Run.Worktree, r.ID, r.Command),
		Observer: observe,
	})
	if err != nil {
		s.endSink(r, out)
		if s.ctx.Err() == nil {
			s.end(x, called(r, "", fmt.Errorf("it could not be started: %w", err)))
		}
		return
	}
	s.mu.Lock()
	gone := s.recs[r.ID] != x
	if !gone {
		x.r.TerminalID, x.out = t.ID, out
		_ = s.saveLocked(x) // logged; only the listing misses it
	}
	s.mu.Unlock()
	if gone {
		s.endSink(r, out)
		// Its thread was archived while it started, after the thread's terminals went.
		if _, err := terminal.KillAndRemoveWhere(ctx, s.opts.Terminals, func(o terminal.Terminal) bool { return o.ID == t.ID }); err != nil {
			s.opts.Log.Warn("end the command of a thread that is gone", "request", r.ID, "terminal", t.ID, "err", err)
		}
		return
	}
	s.opts.Threads.AppRunStarted(r.Thread, r.ID)
	if s.opts.Opened != nil {
		s.opts.Opened(ctx, r.Thread, t.ID)
	}
	s.opts.Log.Info("request's command started", "request", r.ID, "thread", r.Thread, "terminal", t.ID)
	s.changed(r.Thread)
}

// ended hears that x's command ended with code.
func (s *Store) ended(x *rec, code int) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return // the daemon's stop ended it: the next one says so
	}
	s.wg.Add(1)
	s.mu.Unlock()
	defer s.wg.Done()
	<-x.started
	s.mu.Lock()
	r, at, file := x.r, x.at, x.out
	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(s.ctx, readTimeout)
	defer cancel()
	text, err := s.opts.Terminals.ScrollbackText(ctx, r.TerminalID)
	if err != nil && !errors.Is(err, terminal.ErrNotFound) {
		s.opts.Log.Warn("read what a request's command printed", "request", r.ID, "terminal", r.TerminalID, "err", err)
	}
	p := printed{end: textend.Of(text), unread: err != nil}
	if lines, chars, ok := s.endSink(r, file); ok {
		p.file, p.lines, p.chars = file.path, lines, chars
	}
	s.end(x, ran(r, code, s.opts.Now().Sub(at), p))
}

// reask puts x before the user again with a's words, its question as the call found it when the
// yes came. Its thread waits on, and is not told: nothing was done.
func (s *Store) reask(x *rec, a Ask) {
	s.mu.Lock()
	if s.closed || s.recs[x.r.ID] != x {
		s.mu.Unlock()
		return
	}
	was := x.r
	x.r.Title, x.r.Summary, x.r.Command, x.r.Text, x.r.Note = a.Title, a.Summary, a.Command, a.Text, a.Note
	x.r.Allow, x.r.Deny, x.r.Danger, x.r.Call = a.Allow, a.Deny, a.Danger, a.Call
	x.r.State = Pending
	if err := updateRequestAsk(context.WithoutCancel(s.ctx), s.opts.DB, x.r); err != nil {
		s.opts.Log.Error("ask again", "request", x.r.ID, "err", err)
		x.r = was
		s.mu.Unlock()
		s.end(x, called(was, "", fmt.Errorf("it was not asked again: %w", err)))
		return
	}
	r := x.r
	s.mu.Unlock()
	if err := s.opts.Threads.ReaskAppAsk(s.ctx, r.appAsk()); err != nil {
		s.opts.Log.Info("request withdrawn as it was asked again", "request", r.ID, "thread", r.Thread, "err", err)
		s.forget(r.ID)
		return
	}
	s.opts.Log.Info("request asked again", "request", r.ID, "thread", r.Thread, "action", r.Action)
	s.changed(r.Thread)
}

// end records how x ended and tells its thread.
func (s *Store) end(x *rec, o *outcome) {
	s.mu.Lock()
	if s.closed || s.recs[x.r.ID] != x {
		s.mu.Unlock()
		return
	}
	x.r.State, x.outcome = Over, o
	_ = s.saveLocked(x) // logged; the thread is told all the same
	r := x.r
	s.mu.Unlock()
	s.opts.Log.Info("request over", "request", r.ID, "thread", r.Thread, "action", r.Action, "title", o.Title)
	s.tell(r.ID)
	s.changed(r.Thread)
}

// tell wakes the thread of request id with its outcome, and forgets the request once Claude has
// it.
func (s *Store) tell(id string) {
	s.mu.Lock()
	x, ok := s.recs[id]
	if !ok || x.outcome == nil {
		s.mu.Unlock()
		return
	}
	r, o := x.r, *x.outcome
	s.mu.Unlock()
	err := s.opts.Threads.TellAppAsk(r.Thread, o.wake(r), func(context.Context) { s.forget(id) })
	s.opts.Threads.AppRunEnded(r.Thread, id) // after the wake is queued, so that it never reads as finished in between
	switch {
	case err == nil, errors.Is(err, thread.ErrClosed): // the next daemon tells it
	default:
		s.opts.Log.Info("a request's thread is not told", "request", id, "thread", r.Thread, "err", err)
		s.forget(id)
	}
}
