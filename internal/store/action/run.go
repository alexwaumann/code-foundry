package action

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/childproc"
	"github.com/alexwaumann/code-foundry/internal/paths"
	"github.com/alexwaumann/code-foundry/internal/procscan"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/terminal"
	"github.com/alexwaumann/code-foundry/internal/termlabel"
)

// waitDelay bounds how long a finished background run's output pipes may stay open
// (a process it left running in the background holds them) before they are closed.
const waitDelay = 2 * time.Second

// terminalGonePoll is how often Wait checks that a terminal run's terminal still
// exists, for an exit the observer never saw (the terminal store force-removed it).
const terminalGonePoll = time.Second

// runRec is one run's mutable state. run is guarded by Manager.mu.
type runRec struct {
	run Run
	out *tailBuffer // background runs
	pid int         // the process (group leader): the child, or the terminal's
	// started is closed once the run is registered and published; finish waits for it.
	started chan struct{}
	// done is closed when the run has finished.
	done    chan struct{}
	killing bool
}

// public returns the run, with its output when withOutput.
func (r *runRec) public(withOutput bool) Run {
	out := r.run
	if withOutput && r.out != nil {
		out.Output, out.Truncated = r.out.text()
	}
	return out
}

// kill ends a running background run: SIGTERM to its process group, SIGKILL to the
// group after grace. The run finishing first is not enough to skip the SIGKILL: the
// shell can die of the SIGTERM at once and leave a group member that ignores it, so
// only a group that is gone entirely is spared. wg (the Manager's) tracks the
// escalation so Close waits for it; adding to it is safe because a running run's
// process waiter still holds it. Callers hold Manager.mu.
func (r *runRec) kill(grace time.Duration, wg *sync.WaitGroup) {
	if r.run.Mode != ModeBackground || r.run.State != RunRunning || r.pid <= 0 || r.killing {
		return
	}
	r.killing = true
	pgid, done := r.pid, r.done
	_ = syscall.Kill(-pgid, syscall.SIGTERM)
	wg.Add(1)
	go func() {
		defer wg.Done()
		t := time.NewTimer(grace)
		defer t.Stop()
		select {
		case <-done:
			if syscall.Kill(-pgid, 0) != nil {
				return // the whole group is gone
			}
			<-t.C
		case <-t.C:
		}
		_ = syscall.Kill(-pgid, syscall.SIGKILL)
	}()
}

// Run implements Store.
func (m *Manager) Run(ctx context.Context, o RunOptions) (Run, error) {
	if o.ThreadID != "" {
		a, owner, err := m.threadRun(o.ThreadID, o.ProjectID, o.Action)
		if err != nil {
			return Run{}, err
		}
		return m.start(ctx, a, owner, o.Mode, TriggerUser)
	}
	owner, err := m.owner(o.Worktree, o.ProjectID)
	if err != nil {
		return Run{}, err
	}
	a, err := m.Snapshot().Resolve(owner.ProjectID, o.Action)
	if err != nil {
		return Run{}, err
	}
	return m.start(ctx, a, owner, o.Mode, TriggerUser)
}

// owner resolves a run's owner without a thread: the registered worktree at worktree
// (in projectID when given).
func (m *Manager) owner(worktree, projectID string) (Owner, error) {
	switch {
	case worktree != "":
		for _, r := range m.opts.Projects.Snapshot().Projects {
			if projectID != "" && r.ID != projectID {
				continue
			}
			if slices.ContainsFunc(r.Worktrees, func(w project.Worktree) bool { return w.Path == worktree }) {
				return Owner{ProjectID: r.ID, Worktree: worktree}, nil
			}
		}
		return Owner{}, fmt.Errorf("%w: %s is not a worktree of a registered project", ErrInvalidArgument, worktree)
	default:
		return Owner{}, fmt.Errorf("%w: a run needs a thread or a worktree", ErrInvalidArgument)
	}
}

// start runs a for owner and returns the run once it has started.
func (m *Manager) start(ctx context.Context, a Action, owner Owner, mode Mode, trigger Trigger) (Run, error) {
	r, ok := m.opts.Projects.Snapshot().Project(owner.ProjectID)
	if !ok {
		return Run{}, fmt.Errorf("%w: project %s is not registered", ErrNotFound, owner.ProjectID)
	}
	if mode == ModeDefault {
		mode = ModeBackground
		if a.InTerminal {
			mode = ModeTerminal
		}
	}
	if mode == ModeTerminal && m.opts.Terminals == nil {
		return Run{}, fmt.Errorf("%w: terminal runs are not available", ErrFailedPrecondition)
	}
	id, err := newID("r-")
	if err != nil {
		return Run{}, err
	}
	rec := &runRec{
		run: Run{
			ID: id, ActionID: a.ID, ActionName: a.Name, Command: a.Command,
			ProjectID: owner.ProjectID, ThreadID: owner.ThreadID, Worktree: owner.Worktree,
			Mode: mode, Trigger: trigger, State: RunRunning, StartedAt: m.opts.Now(),
		},
		started: make(chan struct{}),
		done:    make(chan struct{}),
	}
	env := append(slices.Clip(m.opts.Env), m.runEnv(r.Path, owner)...)

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return Run{}, ErrClosed
	}
	if mode == ModeBackground {
		m.wg.Add(1) // the process waiter
	}
	m.mu.Unlock()

	switch mode {
	case ModeTerminal:
		t, err := m.opts.Terminals.Create(ctx, terminal.Spec{
			Argv: []string{m.opts.Shell, "-lc", a.Command}, Cwd: owner.Worktree, Env: env,
			Labels:   termlabel.ActionTerminal(owner.ThreadID, owner.ProjectID, owner.Worktree, a.ID, a.Name, id),
			Observer: m.observer(rec),
		})
		if err != nil {
			return Run{}, fmt.Errorf("run action %s in a terminal: %w", a.Name, err)
		}
		rec.run.TerminalID, rec.pid = t.ID, t.Pid
	case ModeBackground:
		if err := m.startProcess(rec, env); err != nil {
			m.wg.Done()
			return Run{}, err
		}
	}

	// Before anybody hears of the run, so that who reads the records then finds it there.
	m.record(ctx, rec.run)

	m.mu.Lock()
	m.runs[id] = rec
	if m.closed {
		rec.kill(m.opts.KillGrace, &m.wg) // Close ran while it started
	}
	dropped := m.trim(owner.ProjectID)
	events := []Event{RunUpdated{Run: rec.public(false)}}
	for _, d := range dropped {
		events = append(events, RunRemoved{ID: d})
	}
	m.rebuild(events...)
	close(rec.started)
	out := rec.public(true)
	m.mu.Unlock()
	m.ports.changed()
	m.log.Info("action run started", "run", id, "action", a.ID, "name", a.Name, "mode", mode.String(),
		"thread", owner.ThreadID, "worktree", owner.Worktree, "terminal", out.TerminalID)
	return out, nil
}

// runEnv is what a run gets on top of the daemon's environment.
func (m *Manager) runEnv(root string, o Owner) []string {
	env := []string{paths.EnvProjectRoot + "=" + root, paths.EnvWorktree + "=" + o.Worktree}
	if o.ThreadID != "" {
		env = append(env, paths.EnvThread+"="+o.ThreadID)
		if m.opts.Token != nil {
			env = append(env, paths.EnvToken+"="+m.opts.Token(o.ThreadID))
		}
	}
	return env
}

// observer finishes a terminal run when its terminal exits. It runs on the terminal's
// actor goroutine, so it only hands the exit off.
func (m *Manager) observer(rec *runRec) terminal.Observer {
	return func(_ string, ev terminal.ObserveEvent) {
		if ev.Exited != nil {
			go m.finish(rec, ev.Exited.Code)
		}
	}
}

// startProcess starts a background run: `<shell> -lc <command>` in its own process
// group, stdin from /dev/null, stdout and stderr into the run's tail buffer.
func (m *Manager) startProcess(rec *runRec, env []string) error {
	rec.out = newTailBuffer(m.opts.OutputLimit, func() { bus.Publish(m.opts.Bus, RunOutput{RunID: rec.run.ID}) })
	cmd := exec.Command(m.opts.Shell, "-lc", rec.run.Command)
	cmd.Dir = rec.run.Worktree
	cmd.Env = childproc.MergeEnv(os.Environ(), env)
	cmd.Stdout, cmd.Stderr = rec.out, rec.out
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.WaitDelay = waitDelay
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("run action %s: %w", rec.run.ActionName, err)
	}
	rec.pid = cmd.Process.Pid
	drop := m.opts.Children.Track(rec.pid, procscan.ReachGroup, "action")
	go func() {
		defer m.wg.Done()
		err := cmd.Wait()
		drop()
		if err != nil && !errors.Is(err, exec.ErrWaitDelay) {
			var ee *exec.ExitError
			if !errors.As(err, &ee) {
				m.log.Warn("action run: wait", "run", rec.run.ID, "err", err)
			}
		}
		m.finish(rec, exitCode(cmd.ProcessState))
	}()
	return nil
}

// exitCode is a process's exit status, 128+signal when a signal ended it, -1 unknown.
func exitCode(ps *os.ProcessState) int {
	if ps == nil {
		return ExitUnknown
	}
	if ws, ok := ps.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		return 128 + int(ws.Signal())
	}
	return ps.ExitCode()
}

// finish records a run's end once, publishes it, and wakes its waiters.
func (m *Manager) finish(rec *runRec, code int) {
	select {
	case <-rec.started:
	case <-m.ctx.Done():
		// Closing: the run may never be published; still wake waiters.
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if rec.run.State == RunExited {
		return
	}
	rec.run.State, rec.run.ExitCode, rec.run.FinishedAt = RunExited, code, m.opts.Now()
	rec.run.Ports = nil
	close(rec.done)
	m.ports.changed()
	r := rec.run
	m.log.Info("action run finished", "run", r.ID, "action", r.ActionID, "name", r.ActionName, "mode", r.Mode.String(),
		"exit", code, "took", r.FinishedAt.Sub(r.StartedAt).Round(time.Millisecond).String())
	if m.runs[r.ID] != rec {
		return // forgotten meanwhile (its project was unregistered)
	}
	m.rebuild(RunUpdated{Run: rec.public(false)}, RunFinished{
		RunID: r.ID, ActionID: r.ActionID, ActionName: r.ActionName, ProjectID: r.ProjectID, ThreadID: r.ThreadID,
		TerminalID: r.TerminalID, Mode: r.Mode, Trigger: r.Trigger, ExitCode: code,
	})
}

// trim forgets projectID's oldest finished runs beyond RunHistory and returns their ids.
// Callers hold m.mu.
func (m *Manager) trim(projectID string) []string {
	var rs []Run
	for _, r := range m.runs {
		if r.run.ProjectID == projectID {
			rs = append(rs, r.run)
		}
	}
	if len(rs) <= m.opts.RunHistory {
		return nil
	}
	sortRuns(rs)
	var dropped []string
	for i := len(rs) - 1; i >= 0 && len(rs)-len(dropped) > m.opts.RunHistory; i-- {
		if rs[i].Finished() {
			delete(m.runs, rs[i].ID)
			dropped = append(dropped, rs[i].ID)
		}
	}
	return dropped
}

// GetRun implements Store.
func (m *Manager) GetRun(_ context.Context, id string) (Run, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.runs[id]
	if !ok {
		return Run{}, fmt.Errorf("%w: no run %q (code-foundry action runs)", ErrNotFound, id)
	}
	return rec.public(true), nil
}

// Output implements Store.
func (m *Manager) Output(_ context.Context, id string, o OutputOptions) (Output, error) {
	m.mu.Lock()
	rec, ok := m.runs[id]
	m.mu.Unlock()
	switch {
	case !ok:
		return Output{}, fmt.Errorf("%w: no run %q (code-foundry action runs)", ErrNotFound, id)
	case rec.out == nil:
		return Output{}, fmt.Errorf("%w: run %q prints to its terminal %s", ErrFailedPrecondition, id, rec.run.TerminalID)
	}
	return rec.out.window(o), nil
}

// StopRun implements Store. A terminal run whose terminal is gone already finishes
// with ExitUnknown.
func (m *Manager) StopRun(ctx context.Context, id string) (Run, error) {
	m.mu.Lock()
	rec, ok := m.runs[id]
	if !ok {
		m.mu.Unlock()
		return Run{}, fmt.Errorf("%w: no run %q (code-foundry action runs)", ErrNotFound, id)
	}
	out := rec.public(false)
	if out.State != RunRunning {
		m.mu.Unlock()
		return out, nil
	}
	if out.Mode == ModeBackground {
		rec.kill(m.opts.KillGrace, &m.wg)
		m.mu.Unlock()
		m.log.Info("action run stopped", "run", id, "action", out.ActionID, "name", out.ActionName)
		return out, nil
	}
	m.mu.Unlock()
	if m.opts.Terminals == nil || out.TerminalID == "" {
		return out, nil
	}
	err := m.opts.Terminals.Kill(ctx, out.TerminalID)
	switch {
	case errors.Is(err, terminal.ErrNotFound):
		m.finish(rec, ExitUnknown)
		return m.GetRun(ctx, id)
	case err != nil:
		return Run{}, fmt.Errorf("stop run %s: kill terminal %s: %w", id, out.TerminalID, err)
	}
	m.log.Info("action run stopped", "run", id, "action", out.ActionID, "name", out.ActionName, "terminal", out.TerminalID)
	return out, nil
}

// Wait implements Store. A terminal run whose terminal is gone without a seen exit
// finishes with ExitUnknown.
func (m *Manager) Wait(ctx context.Context, id string) (Run, error) {
	m.mu.Lock()
	rec, ok := m.runs[id]
	m.mu.Unlock()
	if !ok {
		return Run{}, fmt.Errorf("%w: no run %q (code-foundry action runs)", ErrNotFound, id)
	}
	var tick <-chan time.Time
	if rec.run.Mode == ModeTerminal && m.opts.Terminals != nil {
		t := time.NewTicker(terminalGonePoll)
		defer t.Stop()
		tick = t.C
	}
	for {
		select {
		case <-rec.done:
			m.mu.Lock()
			defer m.mu.Unlock()
			return rec.public(true), nil
		case <-ctx.Done():
			return Run{}, ctx.Err()
		case <-m.ctx.Done():
			return Run{}, ErrClosed
		case <-tick:
			if _, err := m.opts.Terminals.Get(ctx, rec.run.TerminalID); errors.Is(err, terminal.ErrNotFound) {
				m.finish(rec, ExitUnknown)
			}
		}
	}
}

// WorktreeCreated runs projectID's on-worktree-create actions in the background, one
// after another in their order, for the thread threadID whose new worktree is at
// worktree. It returns at once; failures are logged and published as RunFinished.
func (m *Manager) WorktreeCreated(threadID, projectID, worktree string) {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	var acts []Action
	for _, a := range m.projectActions(projectID) {
		if a.OnWorktreeCreate {
			acts = append(acts, a)
		}
	}
	if len(acts) == 0 {
		m.mu.Unlock()
		return
	}
	m.wg.Add(1)
	m.mu.Unlock()
	owner := Owner{ThreadID: threadID, ProjectID: projectID, Worktree: worktree}
	go func() {
		defer m.wg.Done()
		for _, a := range acts {
			r, err := m.start(m.ctx, a, owner, ModeBackground, TriggerWorktreeCreate)
			if err != nil {
				m.log.Warn("worktree-create action did not start", "action", a.ID, "name", a.Name, "thread", threadID, "err", err)
				continue
			}
			r, err = m.waitHook(r.ID)
			if err != nil {
				return // closing
			}
			if r.ExitCode != 0 {
				m.log.Warn("worktree-create action failed", "action", a.ID, "name", a.Name, "thread", threadID,
					"run", r.ID, "exit", r.ExitCode, "output", lastLines(r.Output, 5))
			}
		}
	}()
}

// waitHook waits for an on-worktree-create run, stopping it after HookTimeout so that a
// hook that never exits does not hold back the ones after it. It fails only when the
// store closes.
func (m *Manager) waitHook(id string) (Run, error) {
	ctx, cancel := context.WithTimeout(m.ctx, m.opts.HookTimeout)
	r, err := m.Wait(ctx, id)
	cancel()
	if err == nil || m.ctx.Err() != nil {
		return r, err
	}
	r, _ = m.GetRun(m.ctx, id)
	m.log.Warn("worktree-create action timed out; stopping it", "run", id, "action", r.ActionID, "name", r.ActionName,
		"after", m.opts.HookTimeout.String())
	if _, err := m.StopRun(m.ctx, id); err != nil {
		m.log.Warn("worktree-create action: stop", "run", id, "err", err)
	}
	return m.Wait(m.ctx, id)
}

// lastLines returns the last n lines of s, for a log line.
func lastLines(s string, n int) string {
	lines := strings.Split(strings.TrimRight(s, "\n"), "\n")
	return strings.Join(lines[max(0, len(lines)-n):], "\n")
}
