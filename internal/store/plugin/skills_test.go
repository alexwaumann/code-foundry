package plugin_test

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/skills"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// skillsEnv is an env whose plugins' skills go to a skills folder of its own, with a frontend-only
// plugin "teach" with two skills: its own (/teach) and setup (/teach-setup).
func skillsEnv(t *testing.T) (*env, string) {
	t.Helper()
	var target string
	e := newEnv(t, func(o *plugin.Options) {
		target = filepath.Join(filepath.Dir(o.Dir), "claude", ".claude", "skills")
		o.SkillsDir, o.SkillChoices = target, filepath.Join(filepath.Dir(o.Dir), "plugin-skills.json")
	})
	writePackage(t, filepath.Join(e.opts.Dir, "teach"), "1.0.0")
	return e, target
}

// writePackage writes the package of teach at version into dir.
func writePackage(t *testing.T, dir, version string) {
	t.Helper()
	files := map[string]string{
		"plugin.json":             `{"name":"teach","protocol":2,"version":"` + version + `","skills":"skills","surfaces":[{"id":"board","title":"Board","entry":"ui/index.html"}]}`,
		"ui/index.html":           "page",
		"skills/teach/SKILL.md":   "---\nname: whatever\ndescription: Use teach's commands.\n---\nRun them (" + version + ").",
		"skills/teach/ref/one.md": "more",
		"skills/setup/SKILL.md":   "---\ndescription: Set teach up.\n---\nSet up.",
	}
	for name, text := range files {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// placed lists the skill folders in target.
func placed(t *testing.T, target string) []string {
	t.Helper()
	ents, err := os.ReadDir(target)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	var out []string
	for _, e := range ents {
		out = append(out, e.Name())
	}
	return out
}

func TestPluginSkillsLifecycle(t *testing.T) {
	e, target := skillsEnv(t)
	ctx := t.Context()
	var told []string // what is in place when the threads are told
	e.opts.SkillsChanged = func() { told = placed(t, target) }
	m := e.start()

	p, _ := m.Snapshot().Plugin("teach")
	want := []plugin.Skill{
		{Name: "teach", Folder: "teach", Description: "Use teach's commands.", Enabled: true},
		{Name: "teach-setup", Folder: "setup", Description: "Set teach up.", Enabled: true},
	}
	if !slices.Equal(p.Skills, want) {
		t.Fatalf("skills %+v, want %+v", p.Skills, want)
	}
	if !strings.HasSuffix(p.Consent, "It also teaches your agents 2 skills.") {
		t.Errorf("consent %q", p.Consent)
	}
	if got := placed(t, target); len(got) != 0 {
		t.Fatalf("a disabled plugin's skills are in place: %v", got)
	}

	if _, err := m.Enable(ctx, "teach", true); err != nil {
		t.Fatal(err)
	}
	if got := placed(t, target); !slices.Equal(got, []string{"teach", "teach-setup"}) || !slices.Equal(told, got) {
		t.Fatalf("after enable: %v, told %v", got, told)
	}
	b, err := os.ReadFile(filepath.Join(target, "teach", "SKILL.md"))
	if err != nil || string(b) != "---\nname: teach\ndescription: Use teach's commands.\n---\nRun them (1.0.0)." {
		t.Fatalf("SKILL.md %q %v", b, err)
	}
	if _, err := os.Stat(filepath.Join(target, "teach", "ref", "one.md")); err != nil {
		t.Fatal(err)
	}

	// Off: gone at once, and the record says so.
	if p, err = m.SetSkill(ctx, "teach", "/teach-setup", false); err != nil {
		t.Fatal(err)
	}
	if i := slices.IndexFunc(p.Skills, func(s plugin.Skill) bool { return s.Name == "teach-setup" }); p.Skills[i].Enabled {
		t.Errorf("record still on: %+v", p.Skills)
	}
	if got := placed(t, target); !slices.Equal(got, []string{"teach"}) || !slices.Equal(told, got) {
		t.Fatalf("after off: %v, told %v", got, told)
	}
	if _, err := m.SetSkill(ctx, "teach", "nope", false); !errors.Is(err, plugin.ErrNotFound) || !strings.Contains(err.Error(), "/teach, /teach-setup") {
		t.Errorf("unknown skill: %v", err)
	}

	// An update keeps the choice and brings the new text.
	writePackage(t, filepath.Join(e.opts.Dir, "teach"), "1.1.0")
	if err := m.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	if got := placed(t, target); !slices.Equal(got, []string{"teach"}) {
		t.Fatalf("after update: %v", got)
	}
	if b, _ := os.ReadFile(filepath.Join(target, "teach", "SKILL.md")); !strings.Contains(string(b), "1.1.0") {
		t.Errorf("not the new text: %q", b)
	}

	// A new start (another daemon) reads the choice back.
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	m = e.start()
	if p, _ := m.Snapshot().Plugin("teach"); !p.Skills[0].Enabled || p.Skills[1].Enabled {
		t.Errorf("choice lost over a restart: %+v", p.Skills)
	}
	if _, err := m.SetSkill(ctx, "teach", "teach-setup", true); err != nil {
		t.Fatal(err)
	}
	if got := placed(t, target); !slices.Equal(got, []string{"teach", "teach-setup"}) {
		t.Fatalf("after on: %v", got)
	}

	// Disable takes them all; enable brings them back.
	if _, err := m.Disable(ctx, "teach"); err != nil {
		t.Fatal(err)
	}
	if got := placed(t, target); len(got) != 0 {
		t.Fatalf("after disable: %v", got)
	}
	if _, err := m.SetSkill(ctx, "teach", "teach", false); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Enable(ctx, "teach", true); err != nil {
		t.Fatal(err)
	}
	if got := placed(t, target); !slices.Equal(got, []string{"teach-setup"}) {
		t.Fatalf("after enable again: %v", got)
	}

	// Uninstall takes them and forgets the choice.
	if _, err := m.Uninstall(ctx, "teach", false); err != nil {
		t.Fatal(err)
	}
	if got := placed(t, target); len(got) != 0 {
		t.Fatalf("after uninstall: %v", got)
	}
	writePackage(t, filepath.Join(e.opts.Dir, "teach"), "1.1.0")
	if err := m.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	if p, _ := m.Snapshot().Plugin("teach"); !p.Skills[0].Enabled || !p.Skills[1].Enabled {
		t.Errorf("choice kept over an uninstall: %+v", p.Skills)
	}
}

// A line of a plugin's log is published on the bus by the time the action that wrote it
// returns, with the line in the log, so that a page's watch shows it when the action resolves.
func TestPluginLogLineIsPublishedAtOnce(t *testing.T) {
	e, _ := skillsEnv(t)
	m := e.start()
	if _, err := m.Enable(t.Context(), "teach", true); err != nil {
		t.Fatal(err)
	}
	// Enable returns before the plugin has started, and its start line, written as it starts,
	// would otherwise come after the line this test reads.
	e.waitState("teach", plugin.StateRunning)
	sub := bus.Subscribe[plugin.Logged](e.opts.Bus, 64)
	defer sub.Close()
	if _, err := m.SetSkill(t.Context(), "teach", "teach-setup", false); err != nil {
		t.Fatal(err)
	}
	logged := false
	for len(sub.C()) > 0 {
		// Received before the ||: a receive on its right would stop once one matched, and the
		// loop would never empty the channel.
		l := <-sub.C()
		logged = logged || l.Name == "teach"
	}
	lines, err := m.Logs("teach", 1)
	if err != nil {
		t.Fatal(err)
	}
	if !logged || len(lines) != 1 || lines[0].Text != "skill /teach-setup turned off" {
		t.Errorf("published %v, log %+v", logged, lines)
	}
}

func TestPluginSkillsLeaveOthersAlone(t *testing.T) {
	e, target := skillsEnv(t)
	// The daemon's own skill, and a user's, under a name the plugin wants.
	for _, d := range []string{"code-foundry", "teach-setup"} {
		if err := os.MkdirAll(filepath.Join(target, d), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(target, d, "SKILL.md"), []byte("mine"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	m := e.start()
	if _, err := m.Enable(t.Context(), "teach", true); err != nil {
		t.Fatal(err)
	}
	if got := placed(t, target); !slices.Equal(got, []string{"code-foundry", "teach", "teach-setup"}) {
		t.Fatalf("placed %v", got)
	}
	if b, _ := os.ReadFile(filepath.Join(target, "teach-setup", "SKILL.md")); string(b) != "mine" {
		t.Errorf("overwrote a skill that is not the plugin's: %q", b)
	}
	if _, err := os.Stat(filepath.Join(target, "teach", skills.PluginMarker)); err != nil {
		t.Errorf("no marker: %v", err)
	}
	p, _ := m.Snapshot().Plugin("teach")
	if !slices.ContainsFunc(p.Issues, func(s string) bool {
		return strings.Contains(s, "/teach-setup is the name of a skill that is not this plugin's")
	}) {
		t.Errorf("issues %q", p.Issues)
	}
	if _, err := m.Disable(t.Context(), "teach"); err != nil {
		t.Fatal(err)
	}
	if got := placed(t, target); !slices.Equal(got, []string{"code-foundry", "teach-setup"}) {
		t.Fatalf("after disable %v", got)
	}
}

func TestPluginSkillsBadFolder(t *testing.T) {
	e, _ := skillsEnv(t)
	if err := os.RemoveAll(filepath.Join(e.opts.Dir, "teach", "skills", "setup")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(e.opts.Dir, "teach", "skills", "teach", "SKILL.md"), []byte("no frontmatter"), 0o644); err != nil {
		t.Fatal(err)
	}
	m := e.start()
	p, _ := m.Snapshot().Plugin("teach")
	if len(p.Skills) != 0 || !slices.ContainsFunc(p.Issues, func(s string) bool { return strings.Contains(s, "skills/teach: SKILL.md has no frontmatter") }) {
		t.Fatalf("skills %+v issues %q", p.Skills, p.Issues)
	}
	if strings.Contains(p.Consent, "skill") {
		t.Errorf("consent counts a broken skill: %q", p.Consent)
	}
	if p.State == plugin.StateFailed {
		t.Error("a bad skill failed the plugin")
	}
}
