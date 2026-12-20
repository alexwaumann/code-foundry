package thread

import (
	"context"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/claudestream"
	"github.com/alexwaumann/code-foundry/internal/fsx"
)

// A thread's slash commands (docs/notes/slash-commands-1-daemon.md): the list Claude
// reports in its initialize reply, replaced by every system/commands_changed push, minus
// the deny table (slashdeny.go). Cached on the thread's log and persisted
// (threadcache_db.go): a thread whose process stopped (lifecycle.go) keeps offering the
// last list, also across a daemon restart, until the next handshake replaces it. Of that
// list it offers what "/name" still runs: a plugin's skill whose folder is gone (the plugin
// was turned off or removed, or the skill's switch is off) is left out until it is back.
// Every change is a SlashCommandsChanged event in the thread's seq order, so
// ThreadService.Watch carries it.

// SlashCommand is one slash command a thread offers. A value: never mutate one
// read from a snapshot or an event.
type SlashCommand struct {
	// Name is what follows "/" ("compact", "anthropic-skills:deep-research").
	Name string
	// Description is Claude's (a project skill's ends in " (project)").
	Description string
	// ArgumentHint is shown after the name ("[interval] [prompt]"); "" for none.
	ArgumentHint string
	// Aliases are other names that run it ("/cost" runs usage).
	Aliases []string
	// Builtin marks Claude Code's own commands, bundled skills included; false for
	// user, project and plugin skills and commands.
	Builtin bool
	// PluginSkill is the folder of the plugin's skill it was when Claude reported it
	// (markPluginSkills); "" for any other.
	PluginSkill string `json:",omitempty"`
}

// SlashCommandsChanged is published on the bus (as a ThreadEvent) when a thread's slash
// commands changed: Claude answered initialize with a different list, or pushed a new
// one. Commands nil: none (a thread whose Claude never answered a handshake).
type SlashCommandsChanged struct {
	ThreadID string
	Seq      uint64
	Commands []SlashCommand
}

func (SlashCommandsChanged) isThreadEvent() {}

// Thread implements ThreadEvent.
func (e SlashCommandsChanged) Thread() string { return e.ThreadID }

// visibleSlashCommands is what the composer offers of Claude's list, in Claude's order
// (its skills first, then its built-ins, then plugin skills): one row per name (the
// built-in one when rows share a name, since "/name" runs it, else the first), minus
// the built-ins the deny table names. Never nil.
func visibleSlashCommands(in []claudestream.SlashCommand) []SlashCommand {
	runs := map[string]int{} // name -> index in `in` of the row "/name" runs
	for i, c := range in {
		if j, ok := runs[c.Name]; !ok || (c.Builtin && !in[j].Builtin) {
			runs[c.Name] = i
		}
	}
	out := make([]SlashCommand, 0, len(in))
	for i, c := range in {
		if runs[c.Name] != i {
			continue
		}
		if _, denied := DeniedSlashCommand(c.Name, c.Description); denied && c.Builtin {
			continue
		}
		out = append(out, SlashCommand{
			Name: c.Name, Description: c.Description, ArgumentHint: c.ArgumentHint,
			Aliases: slices.Clone(c.Aliases), Builtin: c.Builtin,
		})
	}
	return out
}

func sameSlashCommands(a, b []SlashCommand) bool {
	if (a == nil) != (b == nil) {
		return false
	}
	return slices.EqualFunc(a, b, func(x, y SlashCommand) bool {
		return x.Name == y.Name && x.Description == y.Description && x.ArgumentHint == y.ArgumentHint &&
			x.Builtin == y.Builtin && x.PluginSkill == y.PluginSkill && slices.Equal(x.Aliases, y.Aliases)
	})
}

// markPluginSkills notes which of cs, as Claude just reported them, are plugins' skills now in
// the skills folder dir (Options.SkillsDir). Claude names one that a project's or the user's
// skill shares its name with after the folder ("claude:hello"), and "/hello" is then the other.
func markPluginSkills(cs []SlashCommand, dir string) {
	if dir == "" {
		return
	}
	prefix := filepath.Base(dir) + ":"
	shared := map[string]bool{}
	for _, c := range cs {
		if name, ok := strings.CutPrefix(c.Name, prefix); ok {
			shared[name] = true
		}
	}
	for i, c := range cs {
		name, qualified := strings.CutPrefix(c.Name, prefix)
		if !c.Builtin && (qualified || !shared[name]) && pluginSkillPlaced(dir, name) {
			cs[i].PluginSkill = name
		}
	}
}

// pluginSkillPlaced reports whether the skills folder dir has a plugin's skill called name.
func pluginSkillPlaced(dir, name string) bool {
	if !filepath.IsLocal(name) {
		return false
	}
	_, err := os.Stat(filepath.Join(dir, ".claude", "skills", name, fsx.PluginSkillMarker))
	return err == nil
}

// setSlashCommands caches cs (nil: none), publishes what the thread offers now, if that
// changed, and persists cs.
func (t *threadLog) setSlashCommands(cs []SlashCommand) {
	t.mu.Lock()
	same := sameSlashCommands(t.commands, cs)
	t.commands = cs
	t.offerLocked()
	t.mu.Unlock()
	if !same && t.saveCommands != nil {
		t.saveCommands(cs)
	}
}

// offerLocked works out what the thread offers of its cached commands now, and publishes a
// change. t.mu held.
func (t *threadLog) offerLocked() {
	offered := t.offeredLocked()
	if sameSlashCommands(t.offered, offered) {
		return
	}
	t.offered = offered
	t.seq++
	t.bookkeeping++
	bus.Publish[ThreadEvent](t.bus, SlashCommandsChanged{ThreadID: t.id, Seq: t.seq, Commands: offered})
}

// offeredLocked is the cached commands without the plugins' skills that are gone.
func (t *threadLog) offeredLocked() []SlashCommand {
	gone := func(c SlashCommand) bool {
		return c.PluginSkill != "" && !pluginSkillPlaced(t.skillsDir, c.PluginSkill)
	}
	if !slices.ContainsFunc(t.commands, gone) {
		return t.commands
	}
	return slices.DeleteFunc(slices.Clone(t.commands), gone)
}

// PluginSkillsChanged is called once plugins' skills came to or went from Options.SkillsDir:
// the threads offer them, or no longer. A thread whose log is not loaded reads them when it is.
func (m *Manager) PluginSkillsChanged() {
	m.tmu.Lock()
	logs := slices.Collect(maps.Values(m.threads))
	m.tmu.Unlock()
	for _, t := range logs {
		t.mu.Lock()
		t.offerLocked()
		t.mu.Unlock()
	}
}

// offersSlashCommand reports whether the thread offers a command called name.
func (t *threadLog) offersSlashCommand(name string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return slices.ContainsFunc(t.offered, func(c SlashCommand) bool { return c.Name == name })
}

func (t *threadLog) slashCommands() []SlashCommand {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.offered
}

// onSlashCommands takes a list from Claude: initialize's reply (pushed false) or a
// system/commands_changed (pushed true). The handshake's answer and the event stream
// reach the runner on different channels, so a push can be handled before the reply
// that preceded it on stdout: once a process pushed, its handshake's list is stale.
func (r *runner) onSlashCommands(cs []claudestream.SlashCommand, pushed bool) {
	st := r.st
	if r.closing || (!pushed && st.commandsPushed) {
		return
	}
	st.commandsPushed = st.commandsPushed || pushed
	visible := visibleSlashCommands(cs)
	markPluginSkills(visible, st.log.skillsDir)
	st.log.setSlashCommands(visible)
}

// SlashCommands implements Store.
func (m *Manager) SlashCommands(ctx context.Context, id string) ([]SlashCommand, error) {
	log, err := m.thread(ctx, id)
	if err != nil {
		return nil, err
	}
	if err := m.refuseTranscriptMissing(id); err != nil {
		return nil, err // a thread that cannot continue offers nothing (transcriptmissing.go)
	}
	return log.slashCommands(), nil
}
