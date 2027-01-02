package thread

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/claudestream"
	"github.com/alexwaumann/code-foundry/internal/model"
)

// Effort changes of a thread. Claude has no live effort switch (no
// set_effort control request), so the runner restarts the process with --resume and
// the new --effort, between turns: the old process gets its stdin closed (it exits
// once idle), then the same runner starts the new one and does the handshake again.
// The thread stays connected throughout; its items, viewers, transcript tailing and
// usage carry on. A send during the restart waits for the new process (held); Interrupt,
// SetModel and SetPermissionMode are refused until it is up (connection). What "Allow for
// session" granted the old process lives in its memory only, so the new one gets it again
// as flags (grants).
//
// Across a daemon restart: the row's Effort is the new level from SetEffort on, and
// EffortPending is not persisted, so a change that had not restarted Claude yet is applied
// by the next spawn (a message to the stopped thread, fork) rather than lost. A thread
// that is not running only changes its row (EffortPending stays false).

// restartPhase is where a restart is.
type restartPhase int

const (
	restartNone     restartPhase = iota
	restartClosing               // the old process's stdin is closed; waiting for its exit
	restartStarting              // the new process is up; waiting for its handshake
)

// SetEffort implements Store.
func (m *Manager) SetEffort(ctx context.Context, id, effort string) (Thread, error) {
	if !slices.Contains(Efforts, effort) {
		return Thread{}, fmt.Errorf("%w: effort %q (want one of %s)", ErrInvalidArgument, effort, strings.Join(Efforts, ", "))
	}
	if err := m.refuseSettingUp(id, "given an effort change"); err != nil {
		return Thread{}, err // as setLive's
	}
	var r *runner
	for {
		live, _, err := m.liveOrStopped(ctx, id)
		if err != nil {
			return Thread{}, err
		}
		if live != nil {
			r = live
			break
		}
		// Not running: the row has it, the next spawn passes it (claudeCommand).
		s, ok, err := m.updateStopped(ctx, id, func(s *Thread) { s.Effort, s.EffortPending = effort, false })
		if err != nil {
			return Thread{}, err
		}
		if ok {
			m.log.Info("thread effort changed for its next start", "thread", id, "effort", effort)
			return s, nil
		}
	}
	cmd := threadCmd{ctx: ctx, effort: &effort, reply: make(chan threadReply, 1)}
	select {
	case r.st.cmds <- cmd:
	case <-r.done:
		return m.SetEffort(ctx, id, effort) // it stopped meanwhile: the row takes it
	case <-ctx.Done():
		return Thread{}, ctx.Err()
	}
	select {
	case rep := <-cmd.reply:
		return rep.thread, rep.err
	case <-ctx.Done():
		return Thread{}, ctx.Err()
	}
}

// restarting: a restart is under way.
func (r *runner) restarting() bool { return r.st.restart != restartNone }

// setEffort records the wanted effort on the row for ctx's call; maybeRestart applies it. A way
// back that finds the effort changed since is refused, and nothing is asked of Claude.
func (r *runner) setEffort(ctx context.Context, effort string) (Thread, error) {
	st := r.st
	m := r.m
	m.mu.Lock()
	rec, err := m.record(r.id)
	if err == nil {
		err = m.changeLocked(ctx, rec, func(rec *record) {
			rec.s.Effort = effort
			rec.s.EffortPending = effort != st.effort
		})
	}
	var s Thread
	if err == nil {
		s = rec.s
	}
	m.mu.Unlock()
	if err != nil {
		return Thread{}, err
	}
	st.wantEffort = effort
	r.log().info("thread effort change requested", "effort", effort, "running", st.effort)
	return s, nil
}

// maybeRestart begins a restart for a pending effort change (or a changed project set,
// runner.dirsStale: members.go) once nothing would be
// lost: connected, idle at the prompt, nothing pending, streaming or running (a
// background agent's tool call keeps running across turns), no background shell
// running (it dies with the process), no turn Claude is about to start for a background
// end (wake.go), no send on its way. A user's restart (restart.go) only waits for the
// prompt: it interrupts a running turn first and cuts background work off.
func (r *runner) maybeRestart() {
	r.flushNotes()
	if r.maybeReseed() { // a pending reseed stops the process instead (reseed.go)
		return
	}
	st := r.st
	if st.restart != restartNone || r.closing || r.finished || !st.initialized || st.first != nil {
		return
	}
	user := st.wantRestart
	switch {
	case user && !st.sd.AtPrompt():
		r.interruptForRestart()
		return
	case user:
	case st.wantEffort == st.effort && !r.dirsStale.Load() && r.moveRestart == nil || !st.sd.AtPrompt() || len(st.log.unfinished()) > 0 || r.bgShells.count() > 0 || r.wakePending:
		return
	}
	r.beginRestart(user)
}

// beginRestart closes the old process's stdin; respawn follows its exit (maybeExited).
func (r *runner) beginRestart(user bool) {
	st := r.st
	r.m.dropPutAway(r.id, "Claude restarted") // a forced restart ends the turn with no result
	st.wantRestart, st.restartInterrupted, st.userRestart = false, false, user
	if st.restartForce != nil {
		st.restartForce.Stop()
		st.restartForce = nil
	}
	st.restart = restartClosing
	st.setSwapping(true)
	switch {
	case user:
		r.log().info("restarting claude for the user", "effort", st.wantEffort, "pid", st.proc.Pid(), "at_prompt", st.sd.AtPrompt())
	case st.wantEffort == st.effort:
		r.log().info("restarting claude for a changed project set", "pid", st.proc.Pid())
	default:
		r.log().info("restarting claude for an effort change", "from", st.effort, "to", st.wantEffort, "pid", st.proc.Pid())
	}
	conn := st.conn
	go func() { _ = conn.CloseStdin() }()
	// Not gone after CloseTimeout: SIGTERM, then SIGKILL (closeNext).
	r.closeStep = 1
	r.closeTimer = time.NewTimer(r.m.opts.CloseTimeout)
}

// respawn starts the new process once the old one has exited (maybeExited): the
// row's current launch options (model, permission mode, members) with the wanted
// effort, resuming the conversation Claude is on (it follows /clear). Before any
// message there is no transcript to resume, so the original launch is reused.
func (r *runner) respawn() {
	st := r.st
	if r.closeTimer != nil {
		r.closeTimer.Stop()
		r.closeTimer = nil
	}
	r.closeStep, r.killed = 0, false
	if to := r.takeFolderMove(); to != "" {
		st.movedTo = to
	}
	r.stopStreamTimers()
	st.conn.Close()
	// Anything the old process still asked on its way out died with it.
	clear(st.pending)
	st.sd.pending = nil
	if st.sd.busy || st.sd.compacting {
		// A user's restart that went ahead mid-turn (restart.go): that turn is over.
		st.proj.cutTurn(r.m.opts.Now())
		st.sd.busy, st.sd.compacting = false, false
	}
	closeUnfinished(st.proj.w, "Claude restarted")
	// Subagents and shells run inside the old process; the new one reports them stopped.
	r.endRuns(orphanRestarted)
	// A defence: maybeRestart does not restart while a shell runs, so none is left here.
	r.endBgShells(orphanRestarted)
	l := r.launch
	if id := r.tail.id; id != "" {
		if _, ok := r.m.opts.Paths.transcriptPath(r.cwd, id); ok {
			l = launch{resume: id}
		}
	}
	// The old process has exited: its cost-state record is in the transcript.
	st.proj.restart(restoredTotals(r.m.opts.Paths, r.cwd, l))
	s, _ := r.m.Snapshot().Thread(r.id)
	s.WorktreePath, s.Effort = r.cwd, st.wantEffort
	// The row's set as it is now goes to the new process; a change after this read sets the flag again.
	st.dirsApplied = r.dirsStale.Swap(false)
	forDirs := st.dirsApplied && st.wantEffort == st.effort
	cs := s
	forMove := r.moveRestart != nil
	if forMove {
		// A move's restart (move.go): the destination's folders, as a start for a move has.
		cs, r.moveRestart = s.withMove(r.moveRestart), nil
	}
	// Never waits (the runner's goroutine): the plugins' current contributions as they are.
	argv, env, extras, mem := r.m.claudeCommand(context.Background(), cs, l, st.grants, false)
	// A missing cwd fails as itself, not as exec's ENOENT (cwd.go); a worktree-mode worktree
	// is made again at the next start (a message), as a cleanup's is.
	var proc *claudestream.Process
	err := r.m.ensureCwd(context.Background(), s)
	if err == nil {
		proc, err = claudestream.Start(claudestream.Spec{
			Argv: argv, Env: env, Dir: r.cwd, Ledger: r.m.opts.Children,
			Conn: claudestream.Options{Log: r.m.log.With("thread", r.id)},
		})
	}
	if err != nil {
		msg := "Claude did not restart for the effort change: " + err.Error()
		if forDirs {
			msg = "Claude did not restart for the changed projects: " + err.Error()
		}
		if forMove {
			msg = "Claude did not restart to move the thread: " + err.Error()
		}
		if st.userRestart {
			msg = "Claude did not restart: " + err.Error()
		}
		r.log().warn("restart claude", "err", err)
		st.restart = restartNone
		st.setSwapping(false)
		st.proj.w.add(Item{ID: st.proj.nextID("err"), Kind: KindError, Text: msg})
		r.failHeld("Claude did not restart")
		r.finish(func(s *Thread) {
			s.State, s.DisconnectReason, s.LastError = StateDisconnected, ReasonSpawnFailed, msg
		})
		return
	}
	st.connMu.Lock()
	st.proc, st.conn = proc, proc.Conn()
	st.connMu.Unlock()
	// The new process has the current extras: no longer stale (envstale.go).
	r.m.update(r.id, mem.fresh, func(rec *record) {
		if rec.run == r {
			rec.spawnedWith(extras)
		}
		if mem.fresh {
			rec.s.MemoryHash = mem.hash // a conversation not saved yet starts again with the memory as it is now
		}
	})
	// A resumed conversation keeps its system prompt: a changed memory goes with the next
	// message (memory.go).
	r.memNote, r.memHash = mem.note, mem.hash
	st.events = st.conn.Events()
	st.initialized, st.outputEnded, st.exited, st.commandsPushed = false, false, false, false
	r.echo = cdEcho{} // the old process's set_cwd echo never comes now
	st.restartFrom, st.effort = st.effort, s.Effort
	st.restart = restartStarting
	r.startedAt = r.m.opts.Now()
	st.restartTimer = time.NewTimer(r.m.opts.StartTimeout)
	r.launch = l
	r.log().info("claude restarted", "pid", proc.Pid(), "argv", argv, "effort", s.Effort)
	r.initialize()
}

// onRestarted: the new process answered the handshake. The timeline says so, the row's
// pending flag clears (unless the effort changed again meanwhile), held sends go out.
func (r *runner) onRestarted() {
	st := r.st
	st.restart = restartNone
	st.setSwapping(false)
	if st.restartTimer != nil {
		st.restartTimer.Stop()
		st.restartTimer = nil
	}
	label := model.EffortLabel(st.effort)
	if label == "" {
		label = "Claude's default"
	}
	if st.userRestart {
		st.userRestart = false
		st.proj.w.add(Item{ID: st.proj.nextID("restart"), Kind: KindCommandOutput, Text: RestartNote})
	}
	if st.effort != st.restartFrom {
		st.proj.w.add(Item{ID: st.proj.nextID("effort"), Kind: KindCommandOutput, Text: "Set reasoning to " + label})
	}
	if st.movedTo != "" {
		// The move set the project list stale too, which is no news beside this.
		st.proj.w.add(Item{ID: st.proj.nextID("restart"), Kind: KindCommandOutput, Text: FolderRestartNote + st.movedTo})
		st.movedTo, st.dirsApplied = "", false
	}
	if st.dirsApplied {
		st.dirsApplied = false
		st.proj.w.add(Item{ID: st.proj.nextID("restart"), Kind: KindCommandOutput, Text: DirsRestartNote})
	}
	r.m.update(r.id, false, func(rec *record) { rec.s.EffortPending = st.wantEffort != st.effort })
	held := st.held
	st.held = nil
	for _, cmd := range held {
		var rep threadReply
		if cmd.ctx != nil && cmd.ctx.Err() != nil {
			// The caller gave up waiting (its Send failed): sending it now would deliver a
			// message the user was told did not go.
			rep.err = cmd.ctx.Err()
		} else {
			rep.item, rep.err = r.sendMessage(cmd.send)
		}
		cmd.reply <- rep
	}
	r.checkStatus()
	r.maybeRestart()
}

// failHeld answers sends held by a restart that will not complete (it failed, the
// thread is closing, the daemon stops) with errProcessGone: Send then waits for this
// process to end and starts the thread with the message as its first prompt, so the
// message is not lost (or, while the daemon stops, gets ErrClosed).
func (r *runner) failHeld(why string) {
	if len(r.st.held) > 0 {
		r.log().info("sends held by the effort restart go to the next process", "why", why, "sends", len(r.st.held))
	}
	for _, cmd := range r.st.held {
		cmd.reply <- threadReply{err: errProcessGone}
	}
	r.st.held = nil
}

// grants are what "Allow for session" answers gave the running process (the request's
// permission_suggestions): Claude keeps session rules and directories in memory only, so
// a restart passes them again (--allowedTools, --disallowedTools, --add-dir). A setMode
// suggestion needs nothing here: the row follows the mode (onModeChange).
type grants struct {
	allow, deny, dirs []string
}

// suggestion is one permission_suggestions entry (sdk.d.ts PermissionUpdate).
type suggestion struct {
	Type  string `json:"type"`
	Rules []struct {
		ToolName    string `json:"toolName"`
		RuleContent string `json:"ruleContent"`
	} `json:"rules"`
	Behavior    string   `json:"behavior"`
	Directories []string `json:"directories"`
}

// add records the suggestions an allow for session applied.
func (g *grants) add(suggestionsJSON string) {
	var list []suggestion
	if suggestionsJSON == "" || json.Unmarshal([]byte(suggestionsJSON), &list) != nil {
		return
	}
	appendNew := func(to []string, v string) []string {
		if v == "" || slices.Contains(to, v) {
			return to
		}
		return append(to, v)
	}
	for _, s := range list {
		switch s.Type {
		case "addRules", "replaceRules":
			for _, rule := range s.Rules {
				v := rule.ToolName
				if rule.RuleContent != "" {
					v += "(" + rule.RuleContent + ")"
				}
				switch s.Behavior {
				case "allow":
					g.allow = appendNew(g.allow, v)
				case "deny":
					g.deny = appendNew(g.deny, v)
				}
			}
		case "addDirectories":
			for _, d := range s.Directories {
				g.dirs = appendNew(g.dirs, d)
			}
		}
	}
}
