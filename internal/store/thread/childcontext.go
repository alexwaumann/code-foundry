package thread

import (
	"os"
	"path/filepath"
	"slices"
)

// What every thread's claude gets for orchestration besides its conversation: the
// protocol commands pre-allowed, and its own TMPDIR.

// ProtocolAllowedTools are the permission rules every thread's claude gets as
// --allowedTools: the Code Foundry verbs an orchestrated child runs as part of the
// protocol (its report, and reading threads and projects), so a supervised thread does
// not ask its orchestrator, an Opus turn each, before them. Read-only verbs and report
// only; anything that changes another thread or a project still asks. Every spawn,
// whatever the mode: a live switch to supervised (SetPermissionMode) keeps the process,
// and so its rules. Plain --allowedTools: a managed settings file that allows only
// managed rules (allowManagedPermissionRulesOnly) ignores them, and the thread asks as
// before.
var ProtocolAllowedTools = []string{
	"Bash(code-foundry thread report:*)",
	"Bash(code-foundry thread ask:*)",
	"Bash(code-foundry thread reports:*)",
	"Bash(code-foundry thread get:*)",
	"Bash(code-foundry thread list:*)",
	"Bash(code-foundry thread read:*)",
	"Bash(code-foundry project list:*)",
}

// allowedTools is a spawn's --allowedTools: the protocol rules, then what the
// conversation's allow-for-session answers granted (an effort restart's), without
// repeats.
func allowedTools(granted []string) []string {
	out := slices.Clone(ProtocolAllowedTools)
	for _, g := range granted {
		if !slices.Contains(out, g) {
			out = append(out, g)
		}
	}
	return out
}

// threadTmp is thread id's own directory under root, "" without a root or an id. Two
// roots hold one each:
//
//   - Options.TmpRoot: its TMPDIR. Its claude, and every command Claude runs, writes its
//     scratch files there instead of the machine's shared /tmp names (children wrote
//     /tmp/bench.txt side by side, E4).
//   - Options.PagesRoot, the artifacts folder: where it makes the pages, documents and images
//     it attaches (artifact.attach), given as paths.EnvPages, so they stay out of the repo and
//     the home root. The whole root is an --add-dir, so an accept-edits thread writes there
//     without asking, also in what another thread made.
func threadTmp(root, id string) string {
	if root == "" || id == "" {
		return ""
	}
	return filepath.Join(root, id)
}

// makeThreadDir makes thread id's directory under root (threadTmp) and returns it; ""
// without a root, or, with a warning, when it cannot be made. what names it in the log.
func (m *Manager) makeThreadDir(root, id, what string) string {
	dir := threadTmp(root, id)
	if dir == "" {
		return ""
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		m.log.Warn("create a thread's "+what, "thread", id, "dir", dir, "err", err)
		return ""
	}
	return dir
}

// tmpEnv makes thread id's TMPDIR and returns its environment entry; nil, with a
// warning, when it cannot be made (the process keeps the daemon's TMPDIR).
func (m *Manager) tmpEnv(id string) []string {
	dir := m.makeThreadDir(m.opts.TmpRoot, id, "TMPDIR; keeping the daemon's")
	if dir == "" {
		return nil
	}
	return []string{"TMPDIR=" + dir}
}

// pagesDir makes thread id's folder of artifacts and returns it; "" when there is none.
func (m *Manager) pagesDir(id string) string {
	return m.makeThreadDir(m.opts.PagesRoot, id, "folder of artifacts")
}

// removeThreadTmp removes thread id's TMPDIR and what its pages kept before v0.26.0
// (Options.PageStorageRoot), once its process is gone (Remove). Its folder of artifacts may
// outlive it, so that is the artifact store's.
func (m *Manager) removeThreadTmp(id string) {
	for _, root := range []string{m.opts.TmpRoot, m.opts.PageStorageRoot} {
		dir := threadTmp(root, id)
		if dir == "" {
			continue
		}
		if err := os.RemoveAll(dir); err != nil {
			m.log.Warn("remove a thread's directory", "thread", id, "dir", dir, "err", err)
		}
	}
}

// reapThreadTmps removes the TMPDIRs of threads that no longer exist (removed while the daemon
// was down, or a removal that failed to delete it), at New. Files in the root stay.
func (m *Manager) reapThreadTmps() {
	root := m.opts.TmpRoot
	if root == "" {
		return
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		if !os.IsNotExist(err) {
			m.log.Warn("read a root of threads' directories", "dir", root, "err", err)
		}
		return
	}
	n := 0
	for _, e := range entries {
		if !e.IsDir() { // a thread's directory only
			continue
		}
		if _, ok := m.recs[e.Name()]; ok {
			continue
		}
		if err := os.RemoveAll(filepath.Join(root, e.Name())); err != nil {
			m.log.Warn("remove a gone thread's directory", "root", root, "dir", e.Name(), "err", err)
			continue
		}
		n++
	}
	if n > 0 {
		m.log.Info("removed the directories of threads that are gone", "root", root, "count", n)
	}
}
