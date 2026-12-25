package thread

import (
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/internal/pagestorage"
)

// What a sandboxed thread does not read: the app's own files (Options.Private), other threads'
// files of output (Options.Output), and a resident's home and transcripts unless it is that
// resident. What it does not write: the home but its worktrees, projects and artifacts
// (Options.Kept), save the folders that it is given there, such as its own TMPDIR or a
// resident's home. Its sandbox keeps a command from writing outside the folders that it is
// given, but not its file tools, which its permission mode judges.
//
// Claude starts with them as settings (--settings). Its permission rules keep them from its
// file tools and from a Bash command that names one, and its sandbox, which takes the rules
// too, from what a command reads and writes in the end. They make no exception inside a folder
// that they deny, so where a thread has a folder of its own its neighbours are named one by
// one, those there as it starts; its sandbox denies reading the whole output folder but its own
// (sandbox.filesystem.allowRead), so a command does not read one made later either. A thread
// that is not sandboxed gets none of them: what it does is the harness's to judge.
//
// A thread that a sandboxed thread started (Thread.Sandboxed) is sandboxed whatever the settings
// of its project say: its settings turn the sandbox on. They come after the project's and the
// user's, so these cannot turn it off; managed settings come after them, and can.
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
		Enabled    bool `json:"enabled,omitempty"`
		Filesystem struct {
			DenyRead  []string `json:"denyRead,omitempty"`
			AllowRead []string `json:"allowRead,omitempty"`
		} `json:"filesystem"`
	} `json:"sandbox"`
}

// privateSettings is the --settings value for a spawn of s, whose own folders (its cwd, TMPDIR
// and --add-dir folders but those every thread reads) are own: "" when its Claude is not
// sandboxed or there is nothing to keep from it.
func (m *Manager) privateSettings(s Thread, own []string) string {
	if !m.spawnsSandboxed(s) {
		return ""
	}
	var c claudeSettings
	c.Sandbox.Enabled = s.Sandboxed
	denyTo := func(tool, p string) {
		for _, p := range ruleSpellings(p) {
			if r := tool + "(/" + p + ")"; !slices.Contains(c.Permissions.Deny, r) {
				c.Permissions.Deny = append(c.Permissions.Deny, r)
			}
		}
	}
	deny := func(p string) { denyTo("Read", p) }
	for _, p := range m.opts.Private {
		deny(p)
		denyTo("Edit", p)
	}
	for _, k := range m.opts.Kept {
		for _, p := range keptPatterns(k, own) {
			denyTo("Edit", p)
		}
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
	if len(c.Permissions.Deny) == 0 && len(c.Sandbox.Filesystem.DenyRead) == 0 && !c.Sandbox.Enabled {
		return ""
	}
	b, _ := json.Marshal(c) // strings only: never fails
	return string(b)
}

// keptPatterns are the path patterns that keep a thread's file tools from writing in entry k of
// the home: k and all in it; none when k is one of the thread's own folders; or, when one of
// them is in k, the entries of k that hold none of them, as they are now. An entry made later
// is open to its file tools until its Claude starts again; its sandbox still keeps a command
// from writing there unless it is given the folder. A folder of its own that holds the home
// (a cwd of ~) gives it none of k.
func keptPatterns(k string, own []string) []string {
	if strings.ContainsAny(filepath.Base(k), "*?[") {
		return []string{k} // files by a pattern
	}
	is := func(o, dir string) bool { return o == dir || o == realPath(dir) }
	holds := func(dir string) bool {
		return slices.ContainsFunc(own, func(o string) bool { return o != "" && (fsx.Within(dir, o) || fsx.Within(realPath(dir), o)) })
	}
	switch {
	case slices.ContainsFunc(own, func(o string) bool { return is(filepath.Clean(o), k) }):
		return nil
	case !holds(k):
		return []string{k, filepath.Join(k, "**")}
	}
	var out []string
	entries, _ := os.ReadDir(k)
	for _, e := range entries {
		if p := filepath.Join(k, e.Name()); !holds(p) {
			out = append(out, p, filepath.Join(p, "**"))
		}
	}
	return out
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
	if s.Sandboxed {
		return true
	}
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
