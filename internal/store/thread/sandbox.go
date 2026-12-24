package thread

// Whether a thread's Claude is sandboxed. A sandboxed one cannot reach the network or write
// outside its folders, but the daemon can, so what the daemon does for it is asked of the user
// first (internal/command Command.Asks). Claude says so itself in the message that starts each
// turn (claudestream.Init), when it has read every settings file, so there is no setting of
// ours and no file for us to read.

// Sandboxed reports whether thread id's Claude runs its commands in a sandbox. It is true
// until the running Claude has said no, and for a thread that is not there.
func (m *Manager) Sandboxed(id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.recs[id]
	return !ok || !rec.unsandboxed
}

// noteSandbox records what thread id's Claude said as a turn began, also for its next spawn
// and the next of its project's (private.go).
func (m *Manager) noteSandbox(id string, sandboxed bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.recs[id]
	if !ok {
		return
	}
	rec.sandboxSaid, rec.sandboxedSaid = true, sandboxed
	m.sandboxByProject[rec.s.ProjectID] = sandboxed
	if rec.unsandboxed == !sandboxed {
		return
	}
	rec.unsandboxed = !sandboxed
	m.log.Info("claude said whether it is sandboxed", "thread", id, "sandboxed", sandboxed)
}
