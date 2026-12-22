package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/pluginskills"
)

// A plugin's skills (pluginsdk.Manifest.Skills) are copied into the skills folder every
// thread's claude loads (Options.SkillsDir) while the plugin is enabled and runs on this Code
// Foundry, each one unless the user turned it off. Claude Code sees a skill come and go in a
// running session too. The store reads them with the manifest (discover), and puts the wanted
// ones in place after every change of what is wanted (syncSkills): enable, disable, restart,
// update, reload, uninstall and a switch. The switches are a small file (Options.SkillChoices),
// not a table: they are the only state, and an uninstall forgets them.

// Skill is one of a plugin's skills as the store has it.
type Skill struct {
	// Name is what threads call it (pluginskills.SkillName), without the slash.
	Name        string
	Folder      string
	Description string
	// Enabled is the user's switch: on unless they turned it off. Threads have it when it is
	// on and the plugin is enabled.
	Enabled bool
}

// skillChoices are the skills the user turned off, by plugin, by folder. Guarded by
// Manager.mu.
type skillChoices map[string][]string

func (c skillChoices) off(plugin, folder string) bool { return slices.Contains(c[plugin], folder) }

// loadSkillChoices reads Options.SkillChoices; a missing file has none.
func (m *Manager) loadSkillChoices() error {
	if m.opts.SkillChoices == "" {
		return nil
	}
	b, err := os.ReadFile(m.opts.SkillChoices)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	} else if err != nil {
		return fmt.Errorf("plugin: skill switches: %w", err)
	}
	var f skillChoicesFile
	if err := json.Unmarshal(b, &f); err != nil {
		return fmt.Errorf("plugin: skill switches: %s: %w", m.opts.SkillChoices, err)
	}
	m.mu.Lock()
	m.skillOff = f.Off
	m.mu.Unlock()
	return nil
}

// skillChoicesFile is what Options.SkillChoices holds.
type skillChoicesFile struct {
	// Off are the folders of the skills turned off, by plugin.
	Off skillChoices `json:"off"`
}

// saveSkillChoicesLocked writes c to Options.SkillChoices. m.mu held.
func (m *Manager) saveSkillChoicesLocked(c skillChoices) error {
	if m.opts.SkillChoices == "" {
		return nil
	}
	b, err := json.MarshalIndent(skillChoicesFile{Off: c}, "", "  ")
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(m.opts.SkillChoices), ".plugin-skills-")
	if err != nil {
		return fmt.Errorf("plugin: skill switches: %w", err)
	}
	_, werr := f.Write(append(b, '\n'))
	if err := errors.Join(werr, f.Close()); err != nil {
		_ = os.Remove(f.Name())
		return fmt.Errorf("plugin: skill switches: %w", err)
	}
	if err := os.Rename(f.Name(), m.opts.SkillChoices); err != nil {
		_ = os.Remove(f.Name())
		return fmt.Errorf("plugin: skill switches: %w", err)
	}
	return nil
}

// SetSkill turns the skill called skill (with or without its slash) of the plugin called name
// on or off, for every thread, at once. The choice outlives updates; an uninstall forgets it.
func (m *Manager) SetSkill(ctx context.Context, name, skill string, on bool) (Plugin, error) {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	if m.isClosed() {
		return Plugin{}, ErrClosed
	}
	if err := ctx.Err(); err != nil {
		return Plugin{}, err
	}
	skill = strings.TrimPrefix(strings.TrimSpace(skill), "/")
	m.mu.Lock()
	e, ok := m.entries[name]
	if !ok {
		m.mu.Unlock()
		return Plugin{}, fmt.Errorf("%w: no plugin %q", ErrNotFound, name)
	}
	i := slices.IndexFunc(e.skills, func(s pluginskills.Skill) bool { return s.Name == skill })
	if i < 0 {
		names := make([]string, len(e.skills))
		for j, s := range e.skills {
			names[j] = "/" + s.Name
		}
		has := "none"
		if len(names) > 0 {
			has = strings.Join(names, ", ")
		}
		m.mu.Unlock()
		return Plugin{}, fmt.Errorf("%w: plugin %s has no skill %q (its skills: %s)", ErrNotFound, name, skill, has)
	}
	folder := e.skills[i].Folder
	if m.skillOff.off(name, folder) == !on {
		m.mu.Unlock()
		return m.public(name), nil
	}
	next := maps.Clone(m.skillOff)
	if next == nil {
		next = skillChoices{}
	}
	if on {
		next[name] = slices.DeleteFunc(slices.Clone(next[name]), func(f string) bool { return f == folder })
		if len(next[name]) == 0 {
			delete(next, name)
		}
	} else {
		next[name] = append(slices.Clone(next[name]), folder)
		slices.Sort(next[name])
	}
	if err := m.saveSkillChoicesLocked(next); err != nil {
		m.mu.Unlock()
		return Plugin{}, err
	}
	m.skillOff = next
	m.publishLocked(e)
	m.mu.Unlock()
	word := "off"
	if on {
		word = "on"
	}
	e.logs.add("host", "", fmt.Sprintf("skill /%s turned %s", skill, word))
	m.syncSkills()
	return m.public(name), nil
}

// forgetSkillChoices drops the switches of the plugin called name (an uninstall).
func (m *Manager) forgetSkillChoices(name string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.skillOff[name]; !ok {
		return
	}
	next := maps.Clone(m.skillOff)
	delete(next, name)
	if err := m.saveSkillChoicesLocked(next); err != nil {
		m.log.Warn("plugin: forget skill switches", "plugin", name, "err", err)
		return
	}
	m.skillOff = next
}

// skillsLocked is e's skills with the user's switches. m.mu held.
func (m *Manager) skillsLocked(e *entry) []Skill {
	out := make([]Skill, len(e.skills))
	for i, s := range e.skills {
		out[i] = Skill{Name: s.Name, Folder: s.Folder, Description: s.Description, Enabled: !m.skillOff.off(e.name, s.Folder)}
	}
	return out
}

// packageFS opens what the package of f (or a bundle) holds, for reading its skills. close
// releases it.
func packageFS(b *bundle, dir string) (fsys fs.FS, closeFn func(), err error) {
	if b != nil {
		return b.source, func() {}, nil
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, nil, err
	}
	return root.FS(), func() { _ = root.Close() }, nil
}

// readSkills reads the skills of the package of f, when its manifest has any, into f.
func readSkills(f *found) {
	if f.err != nil || f.manifest.Skills == "" {
		return
	}
	fsys, done, err := packageFS(f.bundle, f.dir)
	if err != nil {
		f.skillIssues = []string{"skills: " + err.Error()}
		return
	}
	defer done()
	f.skills, f.skillIssues = pluginskills.Read(fsys, f.manifest.Skills, f.manifest.Name)
}

// skillSource is an enabled plugin's wanted skills, as syncSkills copies them.
type skillSource struct {
	plugin string
	bundle *bundle
	dir    string
	skills string // the manifest's folder
	want   []pluginskills.Skill
}

// syncSkills puts the skills of the enabled plugins, but those turned off, in the shared
// skills folder and takes the others out (pluginskills.Sync). What goes wrong becomes an
// issue of the plugin. Called after every change of what is wanted; callers hold opMu, and a
// reload batches its plugins into one sync.
func (m *Manager) syncSkills() {
	if m.opts.SkillsDir == "" || m.skillBatch {
		return
	}
	if m.opts.SkillsChanged != nil {
		defer m.opts.SkillsChanged() // after m.mu is let go
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	var sources []skillSource
	for _, e := range m.entries {
		if !e.row.Enabled || e.loadErr != "" || e.needs != "" || len(e.skills) == 0 {
			continue
		}
		src := skillSource{plugin: e.name, bundle: e.bundle, dir: e.dir, skills: e.manifest.Skills}
		for _, s := range e.skills {
			if !m.skillOff.off(e.name, s.Folder) {
				src.want = append(src.want, s)
			}
		}
		sources = append(sources, src)
	}
	m.mu.Unlock()

	issues := map[string][]string{}
	var want []pluginskills.Want
	for _, src := range sources {
		fsys, done, err := packageFS(src.bundle, src.dir)
		if err != nil {
			issues[src.plugin] = append(issues[src.plugin], "skills: "+err.Error())
			continue
		}
		for _, s := range src.want {
			files, err := pluginskills.Files(fsys, src.skills, s)
			if err != nil {
				issues[src.plugin] = append(issues[src.plugin], fmt.Sprintf("skills: /%s: %v", s.Name, err))
				continue
			}
			want = append(want, pluginskills.Want{Plugin: src.plugin, Name: s.Name, Files: files})
		}
		done()
	}
	placed, err := pluginskills.Sync(m.opts.SkillsDir, want)
	if err != nil {
		m.log.Warn("plugin: skills not all in place", "dir", m.opts.SkillsDir, "err", err)
	}
	for p, is := range placed {
		issues[p] = append(issues[p], is...)
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	was := m.skillSyncIssues
	m.skillSyncIssues = issues
	for name, e := range m.entries {
		if !slices.Equal(was[name], issues[name]) {
			m.publishLocked(e)
		}
	}
}

// SyncSkills puts the plugins' skills in place again: after the daemon's own skills were
// installed (internal/daemon/skills.go), which carries them over but may take a name.
func (m *Manager) SyncSkills() {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.syncSkills()
}
