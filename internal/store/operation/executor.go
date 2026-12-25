package operation

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/alexwaumann/code-foundry/internal/detached"
	"github.com/alexwaumann/code-foundry/internal/repolock"
)

// DefaultWorkers is how many operations one Executor runs at once unless told otherwise.
const DefaultWorkers = 4

// MaxOutput caps Op.Output; the tail is kept.
const MaxOutput = 64 << 10

// truncated begins an output that was cut to its tail.
const truncated = "…(truncated)\n"

// Truncated says whether output, an Op's, is only the end of what there was.
func Truncated(output string) bool { return strings.HasPrefix(output, truncated) }

// ExecutorOptions configures NewExecutor.
type ExecutorOptions struct {
	// Journal records the operations. Required.
	Journal *Journal
	Log     *slog.Logger
	// Runner runs processes. Default ExecRunner{}.
	Runner Runner
	// Workers bounds operations running at once. Default DefaultWorkers.
	Workers int
	// Timeouts bound each kind of operation, from start to finish. Every kind submitted
	// needs one.
	Timeouts map[Kind]time.Duration
	// Follow is the read of a page that shows how an operation ends, for a caller of Submit that
	// stops waiting while it goes on (detached.Error). Empty: that caller gets its context's
	// error.
	Follow string
}

// Executor runs one store's operations on its own workers.
type Executor struct {
	opts  ExecutorOptions
	lanes *lanes
	ctx   context.Context // cancelled by Close: kills running ops
	stop  context.CancelFunc

	mu     sync.Mutex
	closed bool
	held   map[string]int // unfinished ops per lane
}

// NewExecutor returns an Executor. Close stops it.
func NewExecutor(o ExecutorOptions) *Executor {
	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}
	if o.Runner == nil {
		o.Runner = ExecRunner{}
	}
	if o.Workers <= 0 {
		o.Workers = DefaultWorkers
	}
	ctx, stop := context.WithCancel(context.Background())
	return &Executor{opts: o, lanes: newLanes(o.Workers), ctx: ctx, stop: stop, held: map[string]int{}}
}

// Request is one operation to run.
type Request struct {
	// Op describes the operation: its Kind, Title, WorktreePath, ProjectID and Branch.
	// The journal fills in the rest.
	Op Op
	// Lane is what the operation takes turns on: those with one lane run one at a time,
	// in request order. Empty takes turns with nothing.
	Lane string
	// Body does the work. It returns the summary and URL on success; on error the op
	// fails with the error's message as its summary.
	Body func(ctx context.Context, r *Run) (summary, url string, err error)
	// Settle, if set, is called once Body has returned, whether it worked or not, for what
	// has to be true before anybody is told that the operation finished: until it returns,
	// the operation is shown as running and keeps its lane. It changes nothing about the
	// outcome, so it has to return in a time that somebody waits for; it gives its worker
	// back first, so only its own lane waits. Its ctx ends with the executor, not at the
	// operation's deadline: one that ran out of time changed things too. It is not called
	// once the executor is closing.
	Settle func(ctx context.Context)
	// Finished, if set, is called with the finished op, before Submit returns it and
	// before the lane's next operation starts.
	Finished func(Op)
}

// Submit runs r and waits for it. The operation runs on the executor's context, not ctx:
// once queued it completes even if the caller goes away (a push should not be
// half-cancelled because a CLI was interrupted). ctx only bounds the wait.
func (e *Executor) Submit(ctx context.Context, r Request) (Op, error) {
	if repolock.Held(ctx) {
		// The lane comes first: an operation ahead of this one may want that repository.
		return Op{}, fmt.Errorf("%s: %w", r.Op.Title, repolock.ErrNested)
	}
	done := make(chan Op, 1)
	err := e.opts.Journal.add(r.Op, func(op *Op) (bool, error) {
		e.mu.Lock()
		defer e.mu.Unlock()
		if e.closed {
			return false, ErrClosed
		}
		e.held[r.Lane]++
		return e.lanes.submit(r.Lane, func(s *repolock.Slot) { done <- e.run(op, s, r) }), nil
	})
	if err != nil {
		return Op{}, err
	}
	select {
	case op := <-done:
		return op, nil
	case <-ctx.Done():
		if e.opts.Follow == "" {
			return Op{}, ctx.Err()
		}
		return Op{}, detached.Left(ctx, r.Op.Title, e.opts.Follow)
	}
}

// Busy reports whether an operation on lane is queued or running.
func (e *Executor) Busy(lane string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.held[lane] > 0
}

// Close rejects new operations, kills running ones, and waits until every one submitted
// has finished.
func (e *Executor) Close() {
	e.mu.Lock()
	e.closed = true
	e.mu.Unlock()
	e.stop()
	e.lanes.wait()
}

func (e *Executor) run(op *Op, slot *repolock.Slot, r Request) Op {
	e.opts.Journal.start(op)
	timeout := e.opts.Timeouts[op.Kind]
	ctx, cancel := context.WithTimeout(repolock.WithSlot(e.ctx, slot), timeout)
	defer cancel()
	x := NewRun(e.opts.Runner, op.WorktreePath)
	x.progress = func() { e.opts.Journal.progress(op, x.output()) }
	summary, url, err := r.Body(ctx, x)
	if err != nil {
		switch {
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			summary = fmt.Sprintf("timed out after %s", timeout)
			if errors.Is(err, repolock.ErrNoTurn) {
				summary += " waiting for another Git command in this repository"
			}
		case e.ctx.Err() != nil:
			summary = "canceled: daemon is shutting down"
		default:
			summary = err.Error()
		}
	}
	if r.Settle != nil && e.ctx.Err() == nil {
		slot.Release()
		r.Settle(e.ctx)
	}
	// Whoever sees the op finished sees its lane free.
	e.release(r.Lane)
	final := e.opts.Journal.finish(op, outcome{ok: err == nil, summary: summary, output: x.output(), url: url, branch: x.Branch})
	if r.Finished != nil {
		r.Finished(final)
	}
	e.opts.Log.Info("operation", "op", final.ID, "kind", final.Kind.String(), "path", final.WorktreePath,
		"ok", final.OK(), "summary", final.Summary, "duration", final.Duration)
	return final
}

func (e *Executor) release(lane string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.held[lane]--; e.held[lane] == 0 {
		delete(e.held, lane)
	}
}

// Run is one operation's execution: it runs commands in the operation's directory and
// keeps the transcript.
type Run struct {
	// Dir is where commands run.
	Dir string
	// Branch, when the body sets it, replaces Op.Branch: the branch may have changed
	// between the request and the run.
	Branch string

	runner Runner
	out    strings.Builder
	// progress is called when out has grown by a command or by what one printed. Nil for a
	// query outside any operation.
	progress func()
}

// NewRun returns a Run in dir outside any operation, for a query a store makes before it
// submits one.
func NewRun(r Runner, dir string) *Run { return &Run{Dir: dir, runner: r} }

// Exec runs c, appends "$ <cmd>" and its output to the transcript, and returns the
// result. A non-zero exit becomes an error whose message is a summary of the output.
func (x *Run) Exec(ctx context.Context, c Cmd) (Result, error) {
	if c.Dir == "" {
		c.Dir = x.Dir
	}
	fmt.Fprintf(&x.out, "$ %s\n", c)
	if x.progress != nil {
		x.progress()
		defer x.progress()
	}
	res := x.runner.Run(ctx, c)
	// Progress lines ("Rebasing (1/1)\r") would render as one run-on line in the GUI.
	out := strings.ReplaceAll(strings.ReplaceAll(res.Combined, "\r\n", "\n"), "\r", "\n")
	x.out.WriteString(out)
	if out != "" && !strings.HasSuffix(out, "\n") {
		x.out.WriteByte('\n')
	}
	if res.Err != nil {
		if ctx.Err() != nil {
			return res, ctx.Err()
		}
		if res.ExitCode < 0 {
			fmt.Fprintf(&x.out, "%v\n", res.Err)
			return res, fmt.Errorf("%s: %w", displayName(c.Name), res.Err)
		}
		fmt.Fprintf(&x.out, "(exit %d)\n", res.ExitCode)
		return res, errors.New(failureSummary(res.Combined))
	}
	return res, nil
}

// Probe runs a read-only query that is not part of the transcript (its failure is an
// answer, not an error) and returns trimmed stdout and whether it exited 0.
func (x *Run) Probe(ctx context.Context, name string, args ...string) (string, bool) {
	res := x.runner.Run(ctx, Cmd{Dir: x.Dir, Name: name, Args: args})
	return strings.TrimSpace(res.Stdout), res.Err == nil
}

// Note appends a line to the transcript.
func (x *Run) Note(format string, a ...any) {
	fmt.Fprintf(&x.out, format+"\n", a...)
}

func (x *Run) output() string {
	s := x.out.String()
	if len(s) > MaxOutput {
		s = truncated + strings.ToValidUTF8(s[len(s)-MaxOutput:], "")
	}
	return s
}
