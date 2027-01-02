package command_test

import (
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
)

// The commands the settings page offers no keybinding for: CLI queries that print, a
// wait, and verbs the CLI uses to drive the GUI. A new command is bindable unless it is
// added here.
func TestNoKeybindingCommands(t *testing.T) {
	f := newFixture(t)
	want := []string{
		"app.open", "app.status", "daemon.start", "dictation.hold-key", "dictation.learn", "dictation.vocabulary.list", "notification.dismiss --all", "palette.open",
		"action.list", "action.output", "action.runs", "action.stop",
		"artifact.attach", "artifact.delete", "artifact.edit", "artifact.list", "artifact.open", "artifact.save", "command.list", "composer.stage",
		"dictation.status", "dictation.vocabulary.remove",
		"ember.status", "ember.reset.apply", "ember.reset.prepare",
		"ember.followup.act", "ember.followup.answer", "ember.followup.list", "ember.followup.propose",
		"ember.memory.add", "ember.memory.edit", "ember.memory.remove", "ember.memory.list",
		"ember.recall", "ember.request.add", "ember.request.link", "ember.request.list", "ember.request.messages", "ember.request.get", "ember.task.add", "ember.task.edit", "ember.open", "ember.task.done", "ember.task.versions", "ember.task.start", "ember.task.list", "file.discard", "file.edit", "file.unsaved", "memory.list", "memory.add", "memory.remove", "memory.remove --all", "notification.act", "notification.dismiss", "notification.list", "notification.post", "notification.seen", "notification.snooze", "notification.toast.answer", "notification.withdraw",
		"page.check", "page.export", "page.get", "page.open", "page.trust", "page.update.dismiss",
		"mcp.list", "plugin.act", "plugin.check", "plugin.list", "plugin.logs", "plugin.new", "plugin.open", "plugin.search", "plugin.secrets.list",
		"pr.close --closed=false", "pr.draft --draft=false", "pr.branches", "pr.get", "pr.get --fresh", "pr.list", "pr.open",
		"pr.task --kind ask", "pr.task --kind explain", "pr.task --kind findings", "project.edit", "project.locate", "project.list", "request.answer", "request.list",
		"search.promote", "search.list", "search.record", "search.remove", "search.remove --all", "search.start", "search.report", "search.seen", "search.stop",
		"settings.get", "settings.reset", "settings.set",
		"skill.list", "skill.search",
		"terminal.detach-companion", "terminal.list", "terminal.open", "theme.list", "theme.report", "theme.restore", "theme.save",
		"thread.agents", "thread.ask", "thread.pass-up", "thread.list", "thread.message.cancel", "thread.message.resend", "thread.search", "thread.read", "thread.report", "thread.respond", "thread.setup.discard", "thread.shell.stop", "thread.snooze-options", "thread.subscribe", "thread.subscriptions", "thread.unsubscribe", "thread.wait", "thread.edit", "thread.visual.add",
		"thread.new --like active", "thread.snooze --snoozed=false", "thread.unsubscribe --all --shells",
		"undo.list", "undo.run", "usage.get", "diff.open", "file.open", "url.open", "view.find",
		"workspace.edit", "workspace.list", "worktree.list", "file.apps",
		"layout.get", "layout.window", "pane.focus", "pane.move", "pane.resize", "space.move", "space.rename", "space.focus", "tab.focus", "tab.move", "thread.open", "thread.space.move",
		"composer.draft.clear", "composer.draft.discard", "composer.draft.label", "composer.draft.open", "composer.draft.start", "composer.take",
		"backdrop.import", "backdrop.remove",
		// The ways back of undos, which only undo.run runs.
		"git.branch.restore", "workspace.restore",
		// The window's answers to the save dialog of file.write --save-as and the Add Project dialog
		// of a page's project.add.
		"file.picked", "dialog.answered",
		// A plugin's question and pick, which its backend or its page asks.
		"dialog.show", "picker.show",
		// The Show button in a File tab whose view may not read its file: of that tab alone.
		"file.show",
		// The reads that RegisterReads gives a command of their names, the window's own too.
		"backdrop.list", "backdrop.read", "ember.task.version", "ember.task.version.file", "file.directories", "file.ignored", "file.infer", "file.viewable",
		"project.inspect", "project.publish-owners", "project.restore", "repo.get", "repo.search", "thread.commands.builtin", "thread.placement", "thread.request", "worktree.cleanable", "worktree.detail",
		"diff.file", "diff.get", "file.match", "file.read", "file.search", "file.stat", "git.branch.list", "git.log", "pr.image", "pr.reviewers", "terminal.text",
	}
	var got []string
	for _, l := range f.reg.Declared() {
		for _, c := range l.Calls {
			if c.NoKeybinding {
				got = append(got, c.Call)
			}
		}
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("NoKeybinding commands = %v, want %v", got, want)
	}
}

// sharedRoot is the command whose chord name shares (SharedChords), or name itself: two
// commands may bind one chord only when they share it with the same command.
func sharedRoot(name string) string {
	if root, ok := command.SharedChords[name]; ok {
		return root
	}
	return name
}

// calls are everything that a key can run: each command and each of its rows.
func calls(f fixture) []command.Call {
	var out []command.Call
	for _, l := range f.reg.Declared() {
		out = append(out, l.Calls...)
	}
	return out
}

func TestKeybindingsAreUniqueAndNotReserved(t *testing.T) {
	f := newFixture(t)
	owner := map[string]string{} // normalized chord -> call
	for _, l := range calls(f) {
		for _, k := range l.Keybindings {
			chord, err := command.NormalizeChord(k)
			if err != nil {
				t.Errorf("%s binds unparsable chord %q: %v", l.Call, k, err)
			}
			if slices.Contains(command.ReservedChords, chord) {
				t.Errorf("%s binds reserved chord %q", l.Call, k)
			}
			if prev, ok := owner[chord]; ok && sharedRoot(prev) != sharedRoot(l.Call) {
				t.Errorf("%s and %s both bind %q", prev, l.Call, chord)
			}
			owner[chord] = l.Call
		}
	}
}

// A shared chord is the same chord on both calls: the GUI resolves it by where the
// keyboard is, and a command it names must exist.
func TestSharedChordsMatch(t *testing.T) {
	f := newFixture(t)
	byCall := map[string]command.Call{}
	for _, c := range calls(f) {
		byCall[c.Call] = c
	}
	for name, other := range command.SharedChords {
		a, ok := byCall[name]
		b, okOther := byCall[other]
		if !ok || !okOther {
			t.Fatalf("%s or %s is not registered", name, other)
		}
		if !slices.Equal(a.Keybindings, b.Keybindings) {
			t.Errorf("%s keybindings = %v, %s has %v", name, a.Keybindings, other, b.Keybindings)
		}
	}
}

// specKeyRows reads the key table, testdata/shell-keys.md: each row's Key cell and Does cell.
func specKeyRows(t *testing.T) [][2]string {
	t.Helper()
	b, err := os.ReadFile("testdata/shell-keys.md")
	if err != nil {
		t.Fatal(err)
	}
	var rows [][2]string
	for _, line := range strings.Split(string(b), "\n") {
		if !strings.HasPrefix(line, "| ") || strings.HasPrefix(line, "| Key") || strings.HasPrefix(line, "| ---") {
			continue
		}
		cells := strings.Split(line, "|")
		rows = append(rows, [2]string{strings.TrimSpace(cells[1]), strings.TrimSpace(cells[2])})
	}
	return rows
}

// specChords expands a Key cell: "a / b" is two chords, "ctrl+cmd+h j k l, ctrl+cmd+arrows"
// the four letters and the four arrows, "cmd+1…9" nine chords.
func specChords(cell string) []string {
	var out []string
	for _, part := range regexp.MustCompile(` / |, `).Split(cell, -1) {
		switch {
		case regexp.MustCompile(`^(.*\+)([a-z])((?: [a-z])+)$`).MatchString(part):
			m := regexp.MustCompile(`^(.*\+)([a-z])((?: [a-z])+)$`).FindStringSubmatch(part)
			for _, k := range append([]string{m[2]}, strings.Fields(m[3])...) {
				out = append(out, m[1]+k)
			}
		case strings.HasSuffix(part, "+arrows"):
			for _, a := range []string{"left", "down", "up", "right"} {
				out = append(out, strings.TrimSuffix(part, "arrows")+a)
			}
		case strings.HasSuffix(part, "+1…9"):
			for d := 1; d <= 9; d++ {
				out = append(out, strings.TrimSuffix(part, "1…9")+strconv.Itoa(d))
			}
		default:
			out = append(out, part)
		}
	}
	return out
}

// view is a row's chords that are GUI view actions (ReservedChords), not registry commands.
const view = "(view action)"

// The key table (testdata/shell-keys.md) is the keymap: each row's chords,
// in its order, are the default chords of these commands (a row of several verbs spreads its
// chords over them in turn), or GUI view actions, which are reserved. The GUI's half
// (gui/frontend/src/keys/shellKeys.test.ts) checks the same table reaches the same verbs.
func TestShellKeyTable(t *testing.T) {
	want := map[string][]string{
		"cmd+n":                             {"thread.new"},
		"cmd+t":                             {"terminal.new"},
		"cmd+shift+t":                       {"tab.reopen"},
		"cmd+j":                             {"terminal.quick"},
		"cmd+shift+j":                       {"terminal.cycle"},
		"cmd+shift+d":                       {"thread.diff"},
		"cmd+shift+i":                       {"thread.info"},
		"cmd+p":                             {"file.goto"},
		"cmd+k":                             {view},
		"cmd+w":                             {"tab.close"},
		"cmd+shift+w":                       {"pane.close"},
		"cmd+[ / cmd+]":                     {"view.back", "view.forward"},
		"cmd+shift+[ / cmd+shift+]":         {"tab.focus previous", "tab.focus next"},
		"ctrl+cmd+h j k l, ctrl+cmd+arrows": {"pane.focus left", "pane.focus down", "pane.focus up", "pane.focus right"},
		"ctrl+cmd+1…9":                      {view},
		"cmd+1…9":                           {view},
		"cmd+shift+enter":                   {"pane.fullscreen"},
		"cmd+shift+m":                       {"pane.collapse"},
		"cmd+shift+n":                       {"thread.next waiting"},
		"cmd+r":                             {"tab.rename"},
		"cmd+shift+r":                       {"tab.rename --auto"},
		"cmd+b":                             {view},
	}
	f := newFixture(t)
	owner := map[string]string{}
	for _, l := range calls(f) {
		for _, k := range l.Keybindings {
			c, _ := command.NormalizeChord(k)
			owner[c] = l.Call
		}
	}
	rows := specKeyRows(t)
	if len(rows) != len(want) {
		t.Errorf("the spec's table has %d rows, this test %d", len(rows), len(want))
	}
	for _, row := range rows {
		verbs, ok := want[row[0]]
		if !ok {
			t.Errorf("spec row %q is not in this test", row[0])
			continue
		}
		chords := specChords(row[0])
		for i, ch := range chords {
			c, err := command.NormalizeChord(ch)
			if err != nil {
				t.Errorf("row %q: chord %q: %v", row[0], ch, err)
				continue
			}
			verb := verbs[i%len(verbs)]
			if verb == view {
				if !slices.Contains(command.ReservedChords, c) {
					t.Errorf("row %q: %s is a view action but not reserved", row[0], c)
				}
				if owner[c] != "" {
					t.Errorf("row %q: %s is a view action but %s binds it", row[0], c, owner[c])
				}
				continue
			}
			if owner[c] != verb {
				t.Errorf("row %q: %s runs %q, want %q", row[0], c, owner[c], verb)
			}
		}
		// "with shift, move the pane": the same chords with shift move the pane that way.
		if strings.Contains(row[1], "with shift, move the pane") {
			for i, ch := range chords {
				c, _ := command.NormalizeChord(strings.Replace(ch, "cmd+", "cmd+shift+", 1))
				if w := strings.Replace(verbs[i%len(verbs)], "pane.focus ", "pane.move ", 1); owner[c] != w {
					t.Errorf("row %q: %s runs %q, want %q", row[0], c, owner[c], w)
				}
			}
		}
	}
}

// The retired chords are bound to nothing and not reserved: free for a user's own binding. The
// pages they opened keep no chord.
func TestRetiredChords(t *testing.T) {
	f := newFixture(t)
	retired := map[string]string{
		"cmd+shift+e": "the side panel",
		`cmd+\`:       "the panel split",
		`cmd+alt+\`:   "the split panel's other group",
	}
	for _, l := range calls(f) {
		for _, k := range l.Keybindings {
			c, _ := command.NormalizeChord(k)
			if what, ok := retired[c]; ok {
				t.Errorf("%s binds %s, retired with %s", l.Call, c, what)
			}
		}
	}
	for c := range retired {
		if got, err := command.ValidateBinding(c); err != nil || got != c {
			t.Errorf("ValidateBinding(%q) = %q, %v; want it free", c, got, err)
		}
	}
	for _, name := range []string{"pr.dashboard.open", "project.open", "thread.next", "thread.rename"} {
		c, ok := f.reg.Get(name)
		if !ok {
			t.Fatalf("%s not registered", name)
		}
		if len(c.Keybindings) != 0 {
			t.Errorf("%s keybindings = %v, want none", name, c.Keybindings)
		}
	}
	// The side and bottom panel verbs went with their panels: a chord can name none of them.
	for _, name := range []string{"view.panel.toggle", "view.panel.expand", "view.panel.new-tab", "view.panel.split", "view.bottom.toggle"} {
		if _, ok := f.reg.Get(name); ok {
			t.Errorf("%s is still registered", name)
		}
	}
}

// Back and forward through what was focused: a browser's and Finder's chords; the previous
// and next tab in the pane: macOS tab switching (Safari, Terminal). Commands, not GUI view
// actions, so they stay unreserved and rebindable.
func TestHistoryKeybindings(t *testing.T) {
	f := newFixture(t)
	tests := []struct{ name, title, category, chord string }{
		{name: "view.back", title: "Back", category: "View", chord: "cmd+["},
		{name: "view.forward", title: "Forward", category: "View", chord: "cmd+]"},
		{name: "tab.focus previous", title: "Previous Tab", category: "Layout", chord: "cmd+shift+["},
		{name: "tab.focus next", title: "Next Tab", category: "Layout", chord: "cmd+shift+]"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			i := slices.IndexFunc(calls(f), func(c command.Call) bool { return c.Call == tt.name })
			if i < 0 {
				t.Fatalf("%s not registered", tt.name)
			}
			c := calls(f)[i]
			if c.Title != tt.title || c.Category != tt.category {
				t.Errorf("%s title, category = %q, %q; want %q, %s", tt.name, c.Title, c.Category, tt.title, tt.category)
			}
			if !slices.Equal(c.Keybindings, []string{tt.chord}) {
				t.Errorf("%s keybindings = %v, want [%s]", tt.name, c.Keybindings, tt.chord)
			}
			if got, err := command.ValidateBinding(tt.chord); err != nil || got != tt.chord {
				t.Errorf("ValidateBinding(%q) = %q, %v; want it bindable", tt.chord, got, err)
			}
		})
	}
}

func TestNormalizeChord(t *testing.T) {
	tests := []struct{ in, want, err string }{
		{in: "cmd+k", want: "cmd+k"},
		{in: "Shift+Cmd+W", want: "cmd+shift+w"},
		{in: "meta+alt+r", want: "cmd+alt+r"},
		{in: "option+command+r", want: "cmd+alt+r"},
		{in: "cmd+=", want: "cmd+="},
		{in: "cmd++", want: "cmd+="},
		{in: "cmd+/", want: "cmd+/"},
		{in: "cmd+comma", want: "cmd+,"},
		{in: "f2", want: "f2"},
		{in: "ctrl+esc", want: "ctrl+escape"},
		{in: "", err: "empty chord"},
		{in: "hyper+k", err: `unknown modifier "hyper"`},
		{in: "cmd+", err: `unknown key ""`},
		{in: "cmd+π", err: `unknown key "π"`},
	}
	for _, tt := range tests {
		got, err := command.NormalizeChord(tt.in)
		if tt.err != "" {
			if err == nil || err.Error() != tt.err {
				t.Errorf("NormalizeChord(%q) err = %v, want %q", tt.in, err, tt.err)
			}
			continue
		}
		if err != nil || got != tt.want {
			t.Errorf("NormalizeChord(%q) = %q, %v; want %q", tt.in, got, err, tt.want)
		}
	}
}

func TestValidateBinding(t *testing.T) {
	tests := []struct{ in, want, err string }{
		{in: "cmd+shift+n", want: "cmd+shift+n"},
		{in: "ctrl+alt+t", want: "ctrl+alt+t"},
		{in: "f5", want: "f5"},
		{in: "shift+f5", want: "shift+f5"},
		{in: "Cmd+K", err: "cmd+k is reserved by the app"},
		// thread.archive's default since the Needs you jump became `thread.next waiting`: bindable.
		{in: "Shift+Cmd+A", want: "cmd+shift+a"},
		// tab.close's default since the shell: bindable, no longer the side panel's.
		{in: "cmd+w", want: "cmd+w"},
		// Retired with the side panel's split.
		{in: `alt+cmd+\`, want: `cmd+alt+\`},
		{in: `cmd+\`, want: `cmd+\`},
		// The space chords are GUI view actions.
		{in: "ctrl+cmd+3", err: "cmd+ctrl+3 is reserved by the app"},
		{in: "ctrl+cmd+f", err: "cmd+ctrl+f is reserved by the app"},
		{in: "f", err: "f needs cmd, ctrl, or alt (a bare key would steal typing)"},
		{in: "shift+x", err: "shift+x needs cmd, ctrl, or alt (a bare key would steal typing)"},
		{in: "cmd+nope", err: `unknown key "nope"`},
	}
	for _, tt := range tests {
		got, err := command.ValidateBinding(tt.in)
		if tt.err != "" {
			if err == nil || err.Error() != tt.err {
				t.Errorf("ValidateBinding(%q) err = %v, want %q", tt.in, err, tt.err)
			}
			continue
		}
		if err != nil || got != tt.want {
			t.Errorf("ValidateBinding(%q) = %q, %v; want %q", tt.in, got, err, tt.want)
		}
	}
}
