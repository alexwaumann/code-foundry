package thread

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"syscall"
	"time"

	"github.com/alexwaumann/code-foundry/internal/claudestream"
)

// Claude Code's own slash commands, for a composer whose thread has no list of its own:
// a thread Claude never ran in, and the new-thread composer. A thread's list
// (slashcommands.go) is what its Claude reported, so there is none before its first
// handshake; these fill the gap for the built-ins, which are the same in every folder.
// The disk scan (FilesystemService.ListSkills) goes on offering the skills.
//
// They are read from Claude itself, never kept by hand: a short-lived process answers
// the initialize handshake and is closed. Nothing is persisted: the probe runs the
// first time a composer asks (so a daemon nobody asks, a test's, never starts one) and
// again when a thread's handshake reports a Claude Code version the list was not read
// from (an update while the daemon ran).
//
// Measured on Claude Code 2.1.339: the built-ins do not depend on the folder, the
// project, --add-dir, plugins, MCP servers, the model, the effort or the permission
// mode. They do depend on --permission-prompt-tool stdio (it adds send-to-project),
// which every thread passes, and on the provider in the environment (Bedrock offers 16
// fewer), so the probe passes that flag and runs in the environment threads get.

// BuiltinCommands is Claude Code's own slash commands and the version they were read
// from. The zero value: not read (yet).
type BuiltinCommands struct {
	// Version is Claude Code's ("2.1.339"); "" when it reported none.
	Version string
	// Commands are the built-ins minus the deny table (slashdeny.go), in Claude's order.
	Commands []SlashCommand
}

// builtinWait bounds how long BuiltinSlashCommands waits for a probe under way.
const builtinWait = 5 * time.Second

// builtinCloseGrace is how long a probe's process gets to exit once its stdin closed.
const builtinCloseGrace = 2 * time.Second

// builtinRetry is how long a failed probe keeps the next request from starting another.
const builtinRetry = time.Minute

type builtinCatalogue struct {
	mu      sync.Mutex
	cur     BuiltinCommands
	probing chan struct{} // closed when the probe under way ends; nil when none is
	// retryAt is when a request may probe again after a failure.
	retryAt time.Time
	// tried is the last version a handshake asked a probe for: one probe per version,
	// so a probe that keeps failing is not started again by every thread.
	tried string
}

// builtinArgs is the probe's command. --safe-mode starts without the user's skills,
// plugins, hooks and MCP servers (naming.go has the flag's notes), so the reply holds
// only the built-ins, no hook runs and no MCP server starts; without it (safe false:
// a Claude or a policy that refuses the flag) the built-ins are picked out of the whole
// list. --no-session-persistence leaves no transcript.
func builtinArgs(claude string, safe bool) []string {
	argv := []string{claude, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
		"--no-session-persistence", "--permission-prompt-tool", "stdio"}
	if safe {
		argv = append(argv, "--safe-mode")
	}
	return argv
}

// BuiltinSlashCommands returns Claude Code's own slash commands. The first call reads
// them, and a call while that read is under way waits for it briefly. Empty when they
// could not be read; a later call tries again (builtinRetry).
func (m *Manager) BuiltinSlashCommands(ctx context.Context) (BuiltinCommands, error) {
	b := &m.builtins
	b.mu.Lock()
	start := b.cur.Commands == nil && b.probing == nil && !m.opts.Now().Before(b.retryAt)
	b.mu.Unlock()
	if start {
		m.startBuiltinProbe()
	}
	b.mu.Lock()
	cur, probing := b.cur, b.probing
	b.mu.Unlock()
	if cur.Commands != nil || probing == nil {
		return cur, nil
	}
	t := time.NewTimer(builtinWait)
	defer t.Stop()
	select {
	case <-probing:
	case <-t.C:
	case <-ctx.Done():
		return BuiltinCommands{}, ctx.Err()
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.cur, nil
}

// sawClaudeVersion is told the version of every thread handshake: one the list was not
// read from starts a probe, once. Before the list was first read there is nothing to
// refresh.
func (m *Manager) sawClaudeVersion(v string) {
	b := &m.builtins
	b.mu.Lock()
	stale := b.cur.Commands != nil && v != "" && v != b.cur.Version && v != b.tried
	if stale {
		b.tried = v
	}
	b.mu.Unlock()
	if stale {
		m.startBuiltinProbe()
	}
}

func (m *Manager) startBuiltinProbe() {
	b := &m.builtins
	m.mu.Lock()
	closed := m.closed
	if !closed {
		m.wg.Add(1) // under mu, as Shutdown sets closed: never after its Wait began
	}
	m.mu.Unlock()
	if closed {
		return
	}
	b.mu.Lock()
	if b.probing != nil {
		b.mu.Unlock()
		m.wg.Done()
		return
	}
	done := make(chan struct{})
	b.probing = done
	b.mu.Unlock()
	go func() {
		defer m.wg.Done()
		got, safe, err := m.probeBuiltins(m.ctx)
		b.mu.Lock()
		if err == nil {
			b.cur = got
		} else {
			b.retryAt = m.opts.Now().Add(builtinRetry)
		}
		b.probing = nil
		b.mu.Unlock()
		close(done)
		if err != nil {
			m.log.Warn("read claude's built-in slash commands", "err", err)
			return
		}
		// safe_mode false: Claude refused --safe-mode (a warning above says why) and was
		// asked without it.
		m.log.Info("read claude's built-in slash commands", "version", got.Version, "commands", len(got.Commands), "safe_mode", safe)
	}()
}

// probeBuiltins asks a Claude started for it, in safe mode first and without when that
// fails (logged: which of the two answered is how one tells whether a machine's policy
// allows the flag). safe is the mode that answered.
func (m *Manager) probeBuiltins(ctx context.Context) (got BuiltinCommands, safe bool, err error) {
	dir := m.opts.Home // where a thread without a project runs; the built-ins are the same anywhere
	var errs []error
	for _, safe := range []bool{true, false} {
		got, err := m.probeBuiltinsOnce(ctx, dir, safe)
		if err == nil {
			return got, safe, nil
		}
		errs = append(errs, err)
		if ctx.Err() != nil {
			break
		}
		if safe {
			m.log.Warn("claude did not answer in safe mode; reading its built-in slash commands without it", "err", err)
		}
	}
	return BuiltinCommands{}, false, errors.Join(errs...)
}

func (m *Manager) probeBuiltinsOnce(ctx context.Context, dir string, safe bool) (BuiltinCommands, error) {
	proc, err := claudestream.Start(claudestream.Spec{
		Argv: builtinArgs(m.opts.Claude, safe), Env: m.daemonEnv(""), Dir: dir, Ledger: m.opts.Children,
		Conn: claudestream.Options{Log: m.log.With("probe", "builtin commands")},
	})
	if err != nil {
		return BuiltinCommands{}, fmt.Errorf("thread: spawn claude for its built-in commands: %w", err)
	}
	conn := proc.Conn()
	go func() {
		// Nothing but the handshake's answer is wanted, and an unread event would hold
		// the answer back.
		for range conn.Events() {
		}
	}()
	defer func() {
		_ = conn.CloseStdin() // an idle Claude exits
		t := time.NewTimer(builtinCloseGrace)
		defer t.Stop()
		select {
		case <-proc.Done():
		case <-t.C:
			_, _ = proc.SignalGroup(syscall.SIGKILL)
			<-proc.Done()
		}
		conn.Close()
	}()
	ctx, cancel := context.WithTimeout(ctx, m.opts.StartTimeout)
	defer cancel()
	resp, err := conn.Initialize(ctx)
	if err != nil {
		if line := proc.LastStderrLine(); line != "" {
			return BuiltinCommands{}, fmt.Errorf("thread: claude's built-in commands (safe mode %t): %w: %s", safe, err, line)
		}
		return BuiltinCommands{}, fmt.Errorf("thread: claude's built-in commands (safe mode %t): %w", safe, err)
	}
	return BuiltinCommands{Version: resp.ClaudeCodeVersion, Commands: builtinSlashCommands(resp.Commands)}, nil
}

// builtinSlashCommands is the built-ins of Claude's list as the composer offers them
// (visibleSlashCommands: one row per name, minus the deny table). Never nil.
func builtinSlashCommands(in []claudestream.SlashCommand) []SlashCommand {
	own := make([]claudestream.SlashCommand, 0, len(in))
	for _, c := range in {
		if c.Builtin {
			own = append(own, c)
		}
	}
	return visibleSlashCommands(own)
}
