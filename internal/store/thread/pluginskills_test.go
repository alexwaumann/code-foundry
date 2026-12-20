package thread

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// placeSkill puts a plugin's skill in the skills folder of dir, as internal/pluginskills does.
func placeSkill(t *testing.T, dir, name string) string {
	t.Helper()
	p := filepath.Join(dir, ".claude", "skills", name)
	if err := os.MkdirAll(p, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(p, fsx.PluginSkillMarker), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

// Which of the commands Claude reports are plugins' skills: by the skill's folder, also under
// the name Claude gives one that a project's skill shares its name with.
func TestMarkPluginSkills(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "claude")
	for _, name := range []string{"hello", "shared", "compact"} {
		placeSkill(t, dir, name)
	}
	cs := []SlashCommand{{Name: "hello"}, {Name: "shared"}, {Name: "claude:shared"}, {Name: "compact", Builtin: true}, {Name: "local"}, {Name: "../skills/hello"}}
	markPluginSkills(cs, dir)
	var got []string
	for _, c := range cs {
		got = append(got, c.Name+"="+c.PluginSkill)
	}
	want := []string{"hello=hello", "shared=", "claude:shared=shared", "compact=", "local=", "../skills/hello="}
	if !slices.Equal(got, want) {
		t.Errorf("marked %q, want %q", got, want)
	}
}

// A stopped thread offers what "/name" would run: a plugin's skill goes with the plugin, at once
// and after a restart of the daemon, and is back with it.
func TestStoppedThreadDropsPluginSkills(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "claude")
	skill := placeSkill(t, dir, "beta-probe")
	re := newFixtureEnvAt(t, writeCommandsTurn(t), []string{"CF_FAKE_CLAUDE_COMMANDS=" + fixturePath("commands")}, func(o *Options) { o.SkillsDir = dir })
	s := re.create(CreateOptions{})
	if _, err := re.m.Send(re.ctx(), s.ID, Message{Text: "read sub/notes.txt"}); err != nil {
		t.Fatal(err)
	}
	has := func(name string) func([]SlashCommand) bool {
		return func(cs []SlashCommand) bool { return slices.Contains(names(cs), name) }
	}
	re.waitCommands(s.ID, "with the plugin's skill", has("beta-probe"))
	re.waitFor(s.ID, "idle", turnOver)
	if err := re.m.Close(re.ctx(), s.ID); err != nil {
		t.Fatal(err)
	}
	re.waitFor(s.ID, "stopped", func(s Thread) bool { return s.State == StateDisconnected })

	sub := bus.Subscribe[ThreadEvent](re.bus, 16)
	defer sub.Close()
	offered := func(want bool) {
		t.Helper()
		re.m.PluginSkillsChanged()
		ev, ok := (<-sub.C()).(SlashCommandsChanged)
		snap := re.items(s.ID)
		if !ok || ev.Seq != snap.Seq || !slices.Equal(names(ev.Commands), names(snap.Commands)) {
			t.Errorf("told %+v, at seq %d", ev, snap.Seq)
		}
		if has("beta-probe")(snap.Commands) != want || !has("alpha-probe")(snap.Commands) || !has("compact")(snap.Commands) {
			t.Errorf("offers %q, want the plugin's skill: %v", strings.Join(names(snap.Commands), " "), want)
		}
	}
	if err := os.RemoveAll(skill); err != nil {
		t.Fatal(err)
	}
	offered(false)
	re.m.PluginSkillsChanged() // nothing new: nobody is told
	if n := len(sub.C()); n != 0 {
		t.Errorf("%d events for no change", n)
	}
	placeSkill(t, dir, "beta-probe")
	offered(true)

	// What is saved is the whole list, so a daemon that starts without the plugin leaves it out.
	if err := os.RemoveAll(skill); err != nil {
		t.Fatal(err)
	}
	cs, _, err := loadThreadCache(re.ctx(), re.m.opts.DB, s.ID)
	if i := slices.IndexFunc(cs, func(c SlashCommand) bool { return c.Name == "beta-probe" }); err != nil || i < 0 || cs[i].PluginSkill != "beta-probe" {
		t.Errorf("saved %+v, %v", cs, err)
	}
	re.restart()
	if got := re.items(s.ID).Commands; has("beta-probe")(got) || !has("alpha-probe")(got) {
		t.Errorf("after a restart: %q", names(got))
	}
}
