package thread

import (
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

// What a sandboxed thread does not read: the app's own files (Options.Private), other threads'
// files of output (Options.Output), and a resident's home and transcripts unless it is that
// resident. Nor does it write the app's own files, or those that it reads but that say what
// the daemon does (Options.Kept, SandboxSaid): its sandbox keeps a command from writing in the
// home, but not its file tools. Claude starts with them as settings (--settings): its
// permission rules keep them from its file tools and from a Bash command that names one, and
// its sandbox from what a command reads in the end. Claude's rules make no exception inside a folder they deny, so the
// output folders are named one by one, those there as the thread starts; its sandbox denies the
// whole output folder but the thread's own (sandbox.filesystem.allowRead), so a command does not
// read one made later either. A thread that is not sandboxed gets none of them: what it reads is
// the harness's to judge.
//
// A thread's Claude says whether it is sandboxed once it runs (sandbox.go). A spawn takes what
// the thread's last Claude said, else what the last one in its project said, else what the last
// one anywhere said, else that it is, as Claude takes a missing answer. The answers by project
// and the last are kept in a file (Options.SandboxSaid), so that a thread that is not sandboxed
// is not taken for one after a restart; Claude's settings, which decide, are mostly the user's
// own for every project.

// claudeSettings is Claude's settings for the private paths: its permission rules and its
// sandbox's filesystem.
type claudeSettings struct {
	Permissions struct {
		Deny []string `json:"deny,omitempty"`
	} `json:"permissions"`
	Sandbox struct {
		Filesystem struct {
			DenyRead  []string `json:"denyRead,omitempty"`
			AllowRead []string `json:"allowRead,omitempty"`
		} `json:"filesystem"`
	} `json:"sandbox"`
}

// privateSettings is the --settings value for a spawn of s: "" when its Claude is not sandboxed
// or there is nothing to keep from it.
func (m *Manager) privateSettings(s Thread) string {
	if !m.spawnsSandboxed(s) {
		return ""
	}
	var c claudeSettings
	denyTo := func(tool, p string) {
		for _, p := range ruleSpellings(p) {
			c.Permissions.Deny = append(c.Permissions.Deny, tool+"(/"+p+")")
		}
	}
	deny := func(p string) { denyTo("Read", p) }
	for _, p := range m.opts.Private {
		deny(p)
		denyTo("Edit", p)
	}
	for _, p := range m.opts.Kept {
		denyTo("Edit", p)
	}
	if p := m.opts.SandboxSaid; p != "" {
		denyTo("Edit", p) // a thread that said "not sandboxed" here would spawn without these
	}
	if out := m.opts.Output; out != "" {
		own := filepath.Join(out, s.ID)
		entries, _ := os.ReadDir(out) // none yet: nothing to name
		for _, e := range entries {
			if e.IsDir() && e.Name() != s.ID {
				deny(filepath.Join(out, e.Name(), "**"))
			}
		}
		c.Sandbox.Filesystem.DenyRead = []string{realPath(out)}
		c.Sandbox.Filesystem.AllowRead = []string{realPath(own)}
	}
	for _, home := range m.residentHomes(s.ID) {
		deny(filepath.Join(home, "**"))
		deny(filepath.Join(m.opts.Paths.projectDir(home), "**"))
	}
	if len(c.Permissions.Deny) == 0 && len(c.Sandbox.Filesystem.DenyRead) == 0 {
		return ""
	}
	b, _ := json.Marshal(c) // strings only: never fails
	return string(b)
}

// ruleSpellings are the path pattern p and, when its folder is reached by a link, the same in
// the folder it resolves to: Claude checks a path as it is named and as it resolves. The last
// element of p may be a pattern, which names no file.
func ruleSpellings(p string) []string {
	dir, base := filepath.Split(p)
	if r := realPath(filepath.Clean(dir)); r != filepath.Clean(dir) {
		return []string{p, filepath.Join(r, base)}
	}
	return []string{p}
}

// residentHomes are the homes of the residents other than thread id.
func (m *Manager) residentHomes(id string) []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []string
	for rid, rec := range m.recs {
		if rid != id && rec.s.Kind == KindResident && rec.s.WorktreePath != "" {
			out = append(out, rec.s.WorktreePath)
		}
	}
	slices.Sort(out)
	return out
}

// spawnsSandboxed is whether s's next Claude is sandboxed, as far as is known before it says.
func (m *Manager) spawnsSandboxed(s Thread) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if rec, ok := m.recs[s.ID]; ok && rec.sandboxSaid {
		return rec.sandboxedSaid
	}
	if v, ok := m.sandbox.Projects[s.ProjectID]; ok {
		return v
	}
	if m.sandbox.Last != nil {
		return *m.sandbox.Last
	}
	return true
}

// sandboxSaid is what Claude last said of its sandbox: by project id ("" for a thread in
// none), and the last answer anywhere. As kept in Options.SandboxSaid.
type sandboxSaid struct {
	Projects map[string]bool `json:"projects"`
	Last     *bool           `json:"last,omitempty"`
}

// note records an answer in project, and reports whether that changed what is kept.
func (k *sandboxSaid) note(project string, sandboxed bool) bool {
	if v, ok := k.Projects[project]; ok && v == sandboxed && k.Last != nil && *k.Last == sandboxed {
		return false
	}
	if k.Projects == nil {
		k.Projects = map[string]bool{}
	}
	k.Projects[project], k.Last = sandboxed, &sandboxed
	return true
}

// loadSandboxSaid reads what was kept in path: none when there is no file or it cannot be read,
// which costs a thread that is not sandboxed its private paths until its Claude says so.
func loadSandboxSaid(path string, log *slog.Logger) sandboxSaid {
	k := sandboxSaid{Projects: map[string]bool{}}
	if path == "" {
		return k
	}
	b, err := os.ReadFile(path)
	if err == nil {
		err = json.Unmarshal(b, &k)
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Warn("what Claude said of its sandbox is not read: a spawn takes it as sandboxed until it says", "file", path, "err", err)
		return sandboxSaid{Projects: map[string]bool{}}
	}
	if k.Projects == nil {
		k.Projects = map[string]bool{}
	}
	return k
}

// keepSandboxSaid writes what Claude last said to Options.SandboxSaid. A write takes the answers
// as they are once it is its turn, so the last one written has the last answer.
func (m *Manager) keepSandboxSaid() {
	if m.opts.SandboxSaid == "" {
		return
	}
	m.sandboxKeep.Lock()
	defer m.sandboxKeep.Unlock()
	m.mu.Lock()
	b, err := json.Marshal(m.sandbox)
	m.mu.Unlock()
	if err == nil {
		err = pagestorage.WriteAtomic(m.opts.SandboxSaid, b)
	}
	if err != nil {
		m.log.Warn("what Claude said of its sandbox is not kept", "file", m.opts.SandboxSaid, "err", err)
	}
}
