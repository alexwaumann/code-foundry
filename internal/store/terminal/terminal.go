// Package terminal owns PTY-backed terminals. Each terminal is an actor goroutine that
// owns the PTY master, a libghostty-vt emulator, and the attached subscribers. Output is
// fed to the emulator and fanned out to subscribers; Attach starts with a VT snapshot
// of the emulator (see snapshot.go) followed by live output.
//
// The package is program-agnostic: it spawns argv/env/cwd. Its users are the bottom
// panel's shells, action runs and plugins' terminals; what a terminal runs is theirs to
// know.
package terminal

import (
	"context"
	"errors"
	"time"
)

// Errors returned by Store methods. Match with errors.Is.
var (
	ErrNotFound       = errors.New("terminal not found")
	ErrInvalidSpec    = errors.New("invalid terminal spec")
	ErrRunning        = errors.New("terminal is still running")
	ErrExited         = errors.New("terminal has exited")
	ErrInputBacklog   = errors.New("terminal input backlog full")
	ErrClosed         = errors.New("terminal store closed")
	ErrSlowSubscriber = errors.New("attach subscriber too slow; re-attach for a fresh snapshot")
)

// State is a terminal's lifecycle state.
type State int

// States.
const (
	StateRunning State = iota + 1
	StateExited
)

func (s State) String() string {
	switch s {
	case StateRunning:
		return "running"
	case StateExited:
		return "exited"
	default:
		return "unknown"
	}
}

// Spec describes a terminal to create.
type Spec struct {
	// Argv is the program and its arguments. Argv[0] without a slash is resolved
	// against PATH from the merged environment.
	Argv []string
	// Cwd is the working directory. Empty means the daemon user's home directory.
	Cwd string
	// Env entries "KEY=VALUE" are merged over the daemon's environment. A bare "KEY"
	// (no '=') removes KEY from the inherited environment.
	Env []string
	// Cols and Rows are the initial size; zero means 80x24.
	Cols, Rows uint16
	// Labels are opaque to this package (e.g. the thread store's thread id).
	Labels map[string]string
	// Observer, if set, sees every output chunk, title change, alt-screen change,
	// Attach subscriber change, and the exit of this terminal. See Observer for the
	// contract.
	Observer Observer
}

// Observer is called synchronously on the terminal's actor goroutine, in stream order,
// for every event of one terminal. It is the in-process feed for consumers that must
// not miss an event (an action run waits for its exit), unlike Attach subscribers,
// which are dropped when they fall behind.
//
// An Observer must never block and must not call back into the Store for the same
// terminal (that would deadlock the actor): hand the event to another goroutine
// through an unbounded queue or a non-blocking send, and do the work there. Output
// slices are shared and read-only, and stay valid after the call.
type Observer func(id string, ev ObserveEvent)

// ObserveEvent is one event delivered to an Observer. Exactly one field is set.
//
// Output is delivered after the chunk has been fed to the emulator, so ScreenText
// called afterwards (from another goroutine) reflects it. Title and AltScreen are
// delivered as soon as a change is detected (not throttled like TerminalUpdated).
// Exited is the last event.
type ObserveEvent struct {
	Output    []byte
	Title     *string
	AltScreen *bool
	// Attached is the number of Attach subscribers right after one attached or went
	// away (detached, dropped as too slow). Delivered in stream order with Output, so
	// "Output while Attached > 0" means a viewer received that output. Not delivered
	// once the terminal has exited.
	Attached *int
	Exited   *Exit
}

// Terminal is an immutable snapshot of a terminal's metadata. Do not mutate Argv or
// Labels; they are shared between snapshots.
type Terminal struct {
	ID        string
	Argv      []string
	Cwd       string
	Pid       int
	Cols      uint16
	Rows      uint16
	Title     string
	State     State
	ExitCode  int // valid when State == StateExited; 128+signal if killed by a signal
	StartedAt time.Time
	ExitedAt  time.Time
	AltScreen bool
	Labels    map[string]string
	// LiveCwd is the main process's working directory now (a shell's after cd); Cwd
	// until it has been read. Read from the process table (facts.go).
	LiveCwd string
	// Foreground is the command line of the job in the PTY's foreground when it is not
	// the main process: what runs in a shell, as the process table gives it (a
	// pipeline's first process). "" at the shell's prompt, or for a program that does not
	// hand the terminal to a job. Cut at 4 KiB with a trailing "…" (CommandCut).
	Foreground string
	// LastCommand is the last Foreground that ended (or gave way to another job).
	LastCommand string
}

// Snapshot reproduces a terminal's screen when written to a freshly reset emulator of
// size Cols x Rows. See snapshot.go for the exact format.
type Snapshot struct {
	Data      []byte
	Cols      uint16
	Rows      uint16
	AltScreen bool
}

// AttachEvent is one event on an Attach channel. Exactly one field is set.
//
// The first event is always Snapshot. Output chunks follow in PTY order, interleaved
// with Resized at the exact stream position the resize took effect. Exited is sent once
// when the process ends, and Get has the exit by then; the channel then stays open (the final screen remains
// attachable) until the terminal is removed or the caller's context ends, at which
// point the channel is closed. Dropped is sent, and the channel closed, when the
// subscriber fell too far behind; re-attach to resynchronize.
type AttachEvent struct {
	Snapshot *Snapshot
	Output   []byte // shared, read-only
	Resized  *Size
	Exited   *Exit
	Dropped  bool
}

// Size is a terminal size in cells.
type Size struct{ Cols, Rows uint16 }

// Exit describes how a process ended.
type Exit struct{ Code int }

// Bus events published by the store.

// TerminalUpdated is published on create and whenever title, size, alt screen, state,
// or the facts (LiveCwd, Foreground, LastCommand) change. Title, alt-screen and facts
// changes are throttled per terminal.
type TerminalUpdated struct{ Terminal Terminal }

// TerminalRemoved is published when a terminal is removed.
type TerminalRemoved struct{ ID string }

// TextChanged is published after what a terminal shows may have changed (output, a resize), at
// most once per Options.TextInterval and terminal, with the last change always announced. It is
// for who reads the text again (Store.Text) instead of attaching: nobody is attached, so a
// watcher keeps no terminal alive, has no say in its size and is never dropped.
type TextChanged struct{ ID string }

// TextOptions says which rows Store.Text gives. The zero value is the screen.
type TextOptions struct {
	// Rows is how many rows at most, the newest ones; 0 is as many as the screen has.
	Rows int
	// Before takes the rows before this one instead of the newest, to read further back; 0 is
	// not set.
	Before int
	// Unwrap joins the rows of a line that the terminal wrapped.
	Unwrap bool
}

// Text is rows of a terminal as plain text.
type Text struct {
	// Text has a line for each row (fewer with Unwrap), trailing whitespace trimmed and
	// trailing blank rows left out.
	Text string
	// Start and End are the rows it is of, End not among them, counted from the oldest row
	// that the terminal keeps. Total is how many it keeps, the screen's among them. The
	// numbers move when the scrollback is full, cleared or wrapped anew by a resize.
	Start, End, Total int
}

// Event is one item on a Watch channel. Exactly one field is set.
type Event struct {
	Updated   *Terminal
	RemovedID string
}

// Store is the terminal store API. *Manager implements it; terminaltest.Fake is an
// in-memory fake.
type Store interface {
	Create(ctx context.Context, spec Spec) (Terminal, error)
	List(ctx context.Context) []Terminal
	Get(ctx context.Context, id string) (Terminal, error)
	Write(ctx context.Context, id string, data []byte) error
	Resize(ctx context.Context, id string, cols, rows uint16) error
	// Kill sends SIGHUP to the process group, then SIGKILL after a grace period. It
	// returns once the first signal is sent. Killing an exited terminal is a no-op.
	Kill(ctx context.Context, id string) error
	// Remove forgets an exited terminal, closing its Attach channels. It fails with
	// ErrRunning if the process is still running.
	Remove(ctx context.Context, id string) error
	// Attach subscribes to one terminal. The channel is closed when ctx ends, the
	// terminal is removed, or the subscriber is dropped (see AttachEvent).
	Attach(ctx context.Context, id string) (<-chan AttachEvent, error)
	// Watch streams TerminalUpdated/TerminalRemoved for all terminals until ctx ends.
	// It does not replay current state; call List after subscribing.
	Watch(ctx context.Context) (<-chan Event, error)
	// ScreenText returns the active screen (no scrollback) as plain text, one line per
	// row with trailing whitespace trimmed: what a user sees, which the raw output
	// stream need not contain (TUIs position text with cursor movement). Plugins read
	// it (terminal/read). Must not be called from an Observer.
	ScreenText(ctx context.Context, id string) (string, error)
	// ScrollbackText returns the scrollback (as far as MaxScrollbackLines kept it) and
	// the screen below it as plain text, oldest line first: soft-wrapped rows joined into
	// one line, trailing whitespace trimmed, trailing blank rows dropped. On the alternate
	// screen it is that screen alone. Must not be called from an Observer.
	ScrollbackText(ctx context.Context, id string) (string, error)
	// Text returns rows of the scrollback and the screen as plain text, a bounded number of
	// them, at a cost that does not grow with the scrollback's length. It changes nothing
	// about the terminal. Must not be called from an Observer.
	Text(ctx context.Context, id string, o TextOptions) (Text, error)
	// BracketedPaste reports whether the program has turned on bracketed paste (mode
	// 2004), as a shell's line editor does while it reads a command line: text wrapped
	// in ESC[200~ … ESC[201~ is then inserted as is (tabs are not completion, newlines
	// do not run lines one by one). Must not be called from an Observer.
	BracketedPaste(ctx context.Context, id string) (bool, error)
	// AtPrompt reports whether the terminal's own process (a shell) is in the PTY's
	// foreground now, read when asked rather than from the sampled Foreground fact: false
	// while a job it started runs, and false when the foreground group cannot be read or
	// the process has exited. terminal.new --quick --run types into the quick terminal only
	// when it is at its prompt. Must not be called from an Observer.
	AtPrompt(ctx context.Context, id string) (bool, error)
	// SetLabels replaces a terminal's labels (Terminal.Labels) and publishes the change. The
	// process is not touched. The first-load import uses it to make a running shell a
	// thread's quick terminal (docs/notes/shell-18-legacy-import.md).
	SetLabels(ctx context.Context, id string, labels map[string]string) (Terminal, error)
}
