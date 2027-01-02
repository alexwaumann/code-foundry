package settings

import (
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

func field(t *testing.T, key string) Field {
	t.Helper()
	for _, f := range staticFields {
		if f.Key == key {
			return f
		}
	}
	t.Fatalf("no field %s", key)
	return Field{}
}

func TestFieldParse(t *testing.T) {
	exe := filepath.Join(t.TempDir(), "claude")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	plain := filepath.Join(t.TempDir(), "plain")
	if err := os.WriteFile(plain, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		key, in, want, err string
	}{
		{key: KeyAutoName, in: "false", want: "false"},
		{key: KeyAutoName, in: "1", want: "true"},
		{key: KeyAutoName, in: "yes", err: `want true or false, got "yes"`},
		{key: KeyFontSize, in: "14", want: "14"},
		{key: KeyFontSize, in: " 14 ", want: "14"},
		{key: KeyFontSize, in: "8", err: "want 9 to 28, got 8"},
		{key: KeyFontSize, in: "13.5", err: `want an integer, got "13.5"`},
		{key: KeyFetchInterval, in: "0", want: "0"},
		{key: KeyDefaultModel, in: "claude-opus-5-5[1m]", want: "claude-opus-5-5[1m]"},
		// A retired model is refused here; decode puts its replacement in first.
		{key: KeyDefaultModel, in: "claude-opus-4-8[1m]", err: `want one of "claude-opus-5-5[1m]", "claude-sonnet-5-5[1m]", "claude-haiku-5-5[1m]", got "claude-opus-4-8[1m]"`},
		{key: KeyDefaultModel, in: "claude-opus-5-5[1m]", want: "claude-opus-5-5[1m]"},
		{key: KeyDefaultModel, in: "gpt-5", err: `want one of "claude-opus-5-5[1m]", "claude-sonnet-5-5[1m]", "claude-haiku-5-5[1m]", got "gpt-5"`},
		// Retired aliases and unsuffixed ids are rejected.
		{key: KeyDefaultModel, in: "opus", err: `want one of "claude-opus-5-5[1m]", "claude-sonnet-5-5[1m]", "claude-haiku-5-5[1m]", got "opus"`},
		{key: KeyDefaultModel, in: "claude-opus-4-8", err: `want one of "claude-opus-5-5[1m]", "claude-sonnet-5-5[1m]", "claude-haiku-5-5[1m]", got "claude-opus-4-8"`},
		{key: KeyUtilityModel, in: "claude-haiku-5-5[1m]", want: "claude-haiku-5-5[1m]"},
		{key: KeyDefaultEffort, in: "xhigh", want: "xhigh"},
		// A retired effort level is refused here too; decode puts xhigh in for max first.
		{key: KeyDefaultEffort, in: "max", err: `want one of "low", "medium", "high", "xhigh", got "max"`},
		{key: KeyEmberWorkerEffort, in: "max", err: `want one of "low", "medium", "high", "xhigh", got "max"`},
		{key: KeyUtilityModel, in: "claude-opus-5-5[1m]", want: "claude-opus-5-5[1m]"},
		{key: KeyTheme, in: "Dark", err: `want one of "system", "dark", "light", got "Dark"`},
		{key: KeyThemeDark, in: "dracula", want: "dracula"},
		{key: KeyThemeLight, in: "rose-pine-dawn", want: "rose-pine-dawn"},
		{key: KeyThemeDark, in: "catppuccin-latte", err: `Catppuccin Latte ("catppuccin-latte") is a light theme; the dark theme must be one of "github-dark", "catppuccin-mocha", "graphite-dark", "dracula", "gruvbox-dark", "nord", "tokyo-night", "rose-pine", "atom-one-dark", "solarized-dark", "monokai-pro", "kanagawa-wave", "everforest-dark-hard", "ayu-mirage", "petros-dusk"`},
		{key: KeyThemeLight, in: "dracula", err: `Dracula ("dracula") is a dark theme; the light theme must be one of "github-light", "catppuccin-latte", "graphite-light", "gruvbox-light", "rose-pine-dawn", "atom-one-light", "solarized-light"`},
		{key: KeyThemeLight, in: "sepia", err: `unknown theme "sepia"; light themes are "github-light", "catppuccin-latte", "graphite-light", "gruvbox-light", "rose-pine-dawn", "atom-one-light", "solarized-light"`},
		{key: KeyBackdrop, in: "none", want: "none"},
		{key: KeyBackdrop, in: "custom", want: "custom"},
		{key: KeyBackdrop, in: "aurora", err: `want one of "forest", "none", "custom", got "aurora"`},
		{key: KeyBackdropFile, in: "0123456789abcdef0123456789abcdef.png", want: "0123456789abcdef0123456789abcdef.png"},
		{key: KeyBackdropFile, in: "my photo.jpg", want: "my photo.jpg"},
		{key: KeyBackdropFile, in: "", want: ""},
		{key: KeyBackdropFile, in: "../settings.toml", err: `want a file name in the backdrops folder, got "../settings.toml"`},
		{key: KeyBackdropFile, in: "/etc/hosts", err: `want a file name in the backdrops folder, got "/etc/hosts"`},
		{key: KeyBackdropFile, in: ".hidden.png", err: `want a file name in the backdrops folder, got ".hidden.png"`},
		{key: KeyThreadWidth, in: "full", want: "full"},
		{key: KeyThreadWidth, in: "wide", err: `want one of "compact", "comfortable", "full", got "wide"`},
		{key: KeyClaudePath, in: "wt", err: `want an absolute path, got "wt"`},
		{key: KeyClaudePath, in: exe, want: exe},
		{key: KeyClaudePath, in: plain, err: plain + " is not an executable file"},
		{key: KeyClaudePath, in: "/nope/claude", err: "/nope/claude does not exist"},
		{key: KeyFontFamily, in: `[" Iosevka ","","SF Mono"]`, want: `["Iosevka","SF Mono"]`},
		{key: KeyDockBadge, in: "false", want: "false"},
		{key: KeySound, in: "on", err: `want true or false, got "on"`},
		{key: KeySoundVolume, in: "0", want: "0"},
		{key: KeySoundVolume, in: "100", want: "100"},
		{key: KeySoundVolume, in: "101", err: "want 0 to 100, got 101"},
		{key: KeyAlertCooldown, in: "0", want: "0"},
		{key: KeyAlertCooldown, in: "3600", want: "3600"},
		{key: KeyAlertCooldown, in: "-1", err: "want 0 to 3600, got -1"},
	}
	for _, tt := range tests {
		t.Run(tt.key+"="+tt.in, func(t *testing.T) {
			got, err := field(t, tt.key).parse(tt.in)
			if tt.err != "" {
				if err == nil || err.Error() != tt.err {
					t.Fatalf("err = %v, want %q", err, tt.err)
				}
				return
			}
			if err != nil || got != tt.want {
				t.Fatalf("parse = %q, %v; want %q", got, err, tt.want)
			}
		})
	}
}

func TestSchemaShape(t *testing.T) {
	groups := map[string]bool{}
	for _, g := range Groups {
		groups[g.ID] = true
	}
	seen := map[string]bool{}
	for _, f := range staticFields {
		if seen[f.Key] {
			t.Errorf("%s declared twice", f.Key)
		}
		seen[f.Key] = true
		if !groups[f.Group] || !strings.HasPrefix(f.Key, f.Group+".") {
			t.Errorf("%s: group %q does not prefix the key", f.Key, f.Group)
		}
		if f.Title == "" || f.Description == "" || f.bind == nil {
			t.Errorf("%s: title, description and bind are required", f.Key)
		}
		if f.Default != "" {
			if got, err := f.parse(f.Default); err != nil || got != f.Default {
				t.Errorf("%s: default %q does not parse canonically: %q, %v", f.Key, f.Default, got, err)
			}
		}
		if f.Type == Enum && !slices.Contains(f.Enum, f.Default) {
			t.Errorf("%s: default %q is not an enum value", f.Key, f.Default)
		}
		if len(f.EnumLabels) > 0 && len(f.EnumLabels) != len(f.Enum) {
			t.Errorf("%s: %d enum labels for %d values", f.Key, len(f.EnumLabels), len(f.Enum))
		}
	}
	d := Defaults()
	if d.Appearance.FontSize != 13 || !d.Threads.AutoName || d.Appearance.ScrollbackLines != 30000 || d.Appearance.Theme != "system" || d.Appearance.Backdrop != "forest" ||
		d.Appearance.ThreadWidth != "comfortable" ||
		d.GitHub.PollIntervalSeconds != 60 || d.Projects.FetchIntervalSeconds != 120 || d.Advanced.LogLevel != "info" {
		t.Errorf("Defaults() = %+v", d)
	}
}

// TestEnumOptions: what the settings page reads parallel to Enum, and the parent value a
// dependent is shown for, must line up with the fields they name.
func TestEnumOptions(t *testing.T) {
	for _, f := range staticFields {
		if len(f.EnumDescriptions) > 0 && (len(f.EnumDescriptions) != len(f.Enum) || len(f.EnumExamples) != len(f.Enum)) {
			t.Errorf("%s: %d values, %d descriptions, %d examples", f.Key, len(f.Enum), len(f.EnumDescriptions), len(f.EnumExamples))
		}
		if f.DependsOnValue != "" && !slices.Contains(field(t, f.DependsOn).Enum, f.DependsOnValue) {
			t.Errorf("%s: depends on %s being %q, not one of its values", f.Key, f.DependsOn, f.DependsOnValue)
		}
	}
}

var testCmds = []CommandInfo{
	{Name: "thread.new", Title: "New Thread", Category: "Thread", Keybindings: []string{"cmd+n"}},
	{Name: "terminal.new", Title: "New Terminal", Category: "Terminal", Keybindings: []string{"cmd+t"}},
	{Name: "git.fetch", Title: "Refresh", Category: "Project"},
	{Name: "pr.open", Title: "Open Pull Request", Category: "Pull Request"},
	{Name: "thread.list", Title: "List Threads", Category: "Thread", NoKeybinding: true},
	{Name: "app.status", Title: "App Status", Category: "App", NoKeybinding: true},
}

// yieldCmds adds a command whose default yields (CommandInfo.KeybindingsYield): a default given
// to a chord users could bind before.
var yieldCmds = append(slices.Clone(testCmds), CommandInfo{Name: "thread.next", Title: "Next Thread Needing You", Category: "View", Keybindings: []string{"cmd+shift+n"}, KeybindingsYield: true})

// sharedCmds share a default, as the find commands share cmd+f: the window picks by where the user is.
var sharedCmds = append(slices.Clone(testCmds),
	CommandInfo{Name: "page.find", Title: "Find in Page", Category: "View", Keybindings: []string{"cmd+f"}},
	CommandInfo{Name: "thread.find", Title: "Find in Thread", Category: "Thread", Keybindings: []string{"cmd+f"}},
)

func TestResolveKeybindings(t *testing.T) {
	tests := []struct {
		name      string
		raw       map[string]string
		cmds      []CommandInfo
		wantOver  map[string]string
		wantYield []string
		wantIssue map[string]string // key -> message
		wantValue map[string]string
	}{
		{name: "a yielding default with no override on its chord", cmds: yieldCmds, wantOver: map[string]string{},
			wantValue: map[string]string{"keybindings.thread.next": "cmd+shift+n"}},
		{name: "a user's override keeps a yielding default's chord", cmds: yieldCmds,
			raw:       map[string]string{"keybindings.thread.new": "Shift+Cmd+N"},
			wantOver:  map[string]string{"thread.new": "cmd+shift+n"},
			wantYield: []string{"thread.next"},
			wantValue: map[string]string{"keybindings.thread.new": "cmd+shift+n", "keybindings.thread.next": "none"}},
		{name: "the yielding command's own override takes a chord back", cmds: yieldCmds,
			raw:       map[string]string{"keybindings.thread.new": "cmd+shift+n", "keybindings.thread.next": "cmd+shift+y"},
			wantOver:  map[string]string{"thread.new": "cmd+shift+n", "thread.next": "cmd+shift+y"},
			wantValue: map[string]string{"keybindings.thread.next": "cmd+shift+y"}},
		{name: "a yielding command bound to its own default keeps it over a user's override", cmds: yieldCmds,
			raw:      map[string]string{"keybindings.thread.new": "cmd+shift+n", "keybindings.thread.next": "cmd+shift+n"},
			wantOver: map[string]string{},
			wantIssue: map[string]string{
				"keybindings.thread.new":  "cmd+shift+n is already bound to thread.next",
				"keybindings.thread.next": "cmd+shift+n is already bound to thread.new",
			},
			wantValue: map[string]string{"keybindings.thread.new": "cmd+n", "keybindings.thread.next": "cmd+shift+n"}},
		{name: "two overrides on a yielding default's chord drop each other, and it keeps it", cmds: yieldCmds,
			raw:      map[string]string{"keybindings.thread.new": "cmd+shift+n", "keybindings.git.fetch": "cmd+shift+n"},
			wantOver: map[string]string{},
			wantIssue: map[string]string{
				"keybindings.thread.new": "cmd+shift+n is already bound to git.fetch",
				"keybindings.git.fetch":  "cmd+shift+n is already bound to thread.new",
			},
			wantValue: map[string]string{"keybindings.thread.next": "cmd+shift+n"}},
		{name: "an unbound yielding command yields nothing", cmds: yieldCmds,
			raw:       map[string]string{"keybindings.thread.next": "none", "keybindings.git.fetch": "cmd+shift+n"},
			wantOver:  map[string]string{"thread.next": "none", "git.fetch": "cmd+shift+n"},
			wantValue: map[string]string{"keybindings.thread.next": "none"}},
		{name: "defaults", cmds: testCmds, wantOver: map[string]string{},
			wantValue: map[string]string{"keybindings.thread.new": "cmd+n", "keybindings.git.fetch": ""}},
		{name: "override normalizes", cmds: testCmds, raw: map[string]string{"keybindings.git.fetch": "Alt+Cmd+R"},
			wantOver: map[string]string{"git.fetch": "cmd+alt+r"}, wantValue: map[string]string{"keybindings.git.fetch": "cmd+alt+r"}},
		{name: "NoKeybinding command", cmds: testCmds, raw: map[string]string{"keybindings.thread.list": "cmd+y"},
			wantOver: map[string]string{}, wantIssue: map[string]string{"keybindings.thread.list": "thread.list cannot have a keybinding"}},
		{name: "none unbinds", cmds: testCmds, raw: map[string]string{"keybindings.thread.new": "NONE"},
			wantOver: map[string]string{"thread.new": "none"}, wantValue: map[string]string{"keybindings.thread.new": "none"}},
		{name: "reserved chord", cmds: testCmds, raw: map[string]string{"keybindings.thread.new": "cmd+k"},
			wantOver: map[string]string{}, wantIssue: map[string]string{"keybindings.thread.new": "cmd+k is reserved by the app"},
			wantValue: map[string]string{"keybindings.thread.new": "cmd+n"}},
		{name: "collides with a default", cmds: testCmds, raw: map[string]string{"keybindings.git.fetch": "cmd+t"},
			wantOver: map[string]string{}, wantIssue: map[string]string{"keybindings.git.fetch": "cmd+t is already bound to terminal.new"}},
		{name: "unbinding frees the chord", cmds: testCmds,
			raw:      map[string]string{"keybindings.terminal.new": "none", "keybindings.git.fetch": "cmd+t"},
			wantOver: map[string]string{"terminal.new": "none", "git.fetch": "cmd+t"}},
		{name: "swap", cmds: testCmds,
			raw:      map[string]string{"keybindings.terminal.new": "cmd+n", "keybindings.thread.new": "cmd+t"},
			wantOver: map[string]string{"terminal.new": "cmd+n", "thread.new": "cmd+t"}},
		{name: "two overrides collide", cmds: testCmds,
			raw:      map[string]string{"keybindings.terminal.new": "cmd+j", "keybindings.thread.new": "cmd+j"},
			wantOver: map[string]string{},
			wantIssue: map[string]string{
				"keybindings.terminal.new": "cmd+j is already bound to thread.new",
				"keybindings.thread.new":   "cmd+j is already bound to terminal.new",
			}},
		{name: "a shared default set by hand", cmds: sharedCmds, raw: map[string]string{"keybindings.page.find": "cmd+f"},
			wantOver:  map[string]string{"page.find": "cmd+f"},
			wantValue: map[string]string{"keybindings.page.find": "cmd+f", "keybindings.thread.find": "cmd+f"}},
		{name: "another command on a shared default", cmds: sharedCmds, raw: map[string]string{"keybindings.git.fetch": "cmd+f"},
			wantOver:  map[string]string{},
			wantIssue: map[string]string{"keybindings.git.fetch": "cmd+f is already bound to page.find, thread.find"}},
		{name: "unknown command", cmds: testCmds, raw: map[string]string{"keybindings.nope.nope": "cmd+j"},
			wantOver: map[string]string{}, wantIssue: map[string]string{"keybindings.nope.nope": `unknown command "nope.nope"`}},
		{name: "syntax only before commands are known", raw: map[string]string{"keybindings.nope.nope": "cmd+j", "keybindings.x.y": "cmd+q"},
			wantOver: map[string]string{"nope.nope": "cmd+j"}, wantIssue: map[string]string{"keybindings.x.y": "cmd+q is reserved by the app"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			over, yielded, values, issues := resolveKeybindings(tt.raw, tt.cmds)
			if !maps.Equal(over, tt.wantOver) {
				t.Errorf("overrides = %v, want %v", over, tt.wantOver)
			}
			if !slices.Equal(yielded, tt.wantYield) {
				t.Errorf("yielded = %v, want %v", yielded, tt.wantYield)
			}
			got := map[string]string{}
			for _, is := range issues {
				got[is.Key] = is.Message
			}
			if !maps.Equal(got, tt.wantIssue) && !(len(got) == 0 && len(tt.wantIssue) == 0) {
				t.Errorf("issues = %v, want %v", got, tt.wantIssue)
			}
			for k, v := range tt.wantValue {
				if values[k] != v {
					t.Errorf("values[%s] = %q, want %q", k, values[k], v)
				}
			}
		})
	}
}

func TestKeybindingFields(t *testing.T) {
	fs := keybindingFields(testCmds)
	var keys []string
	for _, f := range fs {
		keys = append(keys, f.Key)
	}
	// Sorted by category, then title; NoKeybinding commands left out.
	want := []string{"keybindings.git.fetch", "keybindings.pr.open", "keybindings.terminal.new", "keybindings.thread.new"}
	if !slices.Equal(keys, want) {
		t.Fatalf("keys = %v, want %v", keys, want)
	}
	if f := fs[3]; f.Default != "cmd+n" || f.Type != Keybinding || f.Title != "New Thread" || f.Placeholder != "thread.new" ||
		f.Page != PageKeybindings || f.Section != "thread" {
		t.Errorf("thread.new field = %+v", f)
	}
	if fs[1].Section != "pull-request" || fs[0].Default != "" {
		t.Errorf("fields = %+v", fs)
	}
	// The section names the category, so a "<Category>: " prefix goes.
	if got := keybindingFields([]CommandInfo{{Name: "git.fetch", Title: "Git: Fetch", Category: "Git"}})[0].Title; got != "Fetch" {
		t.Errorf("git.fetch title = %q, want Fetch", got)
	}
	// No value for a command without a field.
	if _, _, values, _ := resolveKeybindings(nil, testCmds); len(values) != len(fs) {
		t.Errorf("values = %v, want one per field", values)
	}

	// The keybindings page: one section per category with a bindable command, in the
	// palette's order; Daemon has none.
	var secs []Section
	for _, p := range pages(testCmds) {
		if p.ID == PageKeybindings {
			secs = p.Sections
		}
	}
	wantSecs := []Section{{ID: "project", Title: "Project"}, {ID: "pull-request", Title: "Pull Request"}, {ID: "terminal", Title: "Terminal"}, {ID: "thread", Title: "Thread"}}
	if !slices.Equal(secs, wantSecs) {
		t.Errorf("keybinding sections = %v, want %v", secs, wantSecs)
	}
	if len(Pages[slices.IndexFunc(Pages, func(p Page) bool { return p.ID == PageKeybindings })].Sections) != 0 {
		t.Errorf("pages() changed Pages")
	}
}

// TestPages checks the display hierarchy: every field's page and section exist, every
// section has fields, a row stays within one section, and DependsOn names a Bool field.
func TestPages(t *testing.T) {
	fields := append(slices.Clone(staticFields), keybindingFields(testCmds)...)
	type ref struct{ page, section string }
	count := map[ref]int{}
	pageIDs := map[string]bool{}
	for _, p := range pages(testCmds) {
		if pageIDs[p.ID] {
			t.Errorf("page %s declared twice", p.ID)
		}
		pageIDs[p.ID] = true
		if p.Title == "" || len(p.Sections) == 0 {
			t.Errorf("page %s: title and sections are required", p.ID)
		}
		for _, s := range p.Sections {
			if _, dup := count[ref{p.ID, s.ID}]; dup {
				t.Errorf("section %s/%s declared twice", p.ID, s.ID)
			}
			count[ref{p.ID, s.ID}] = 0
		}
		if len(p.Sections) > 1 {
			for _, s := range p.Sections {
				if s.Title == "" {
					t.Errorf("section %s/%s: only a page's single section may be untitled", p.ID, s.ID)
				}
			}
		}
	}
	byKey := map[string]Field{}
	rowSection := map[string]ref{}
	prevRow := ""
	for _, f := range fields {
		byKey[f.Key] = f
		if _, ok := unitWords[f.Unit]; f.Unit != "" && !ok {
			t.Errorf("%s: unit %q has no unitWords entry", f.Key, f.Unit)
		}
	}
	var prev ref
	seen := map[ref]bool{}
	for _, f := range fields {
		at := ref{f.Page, f.Section}
		n, ok := count[at]
		if !ok {
			t.Errorf("%s: page %q section %q is not in Pages", f.Key, f.Page, f.Section)
			continue
		}
		count[at] = n + 1
		// A section's fields are one run, so field order is display order.
		if at != prev && seen[at] {
			t.Errorf("%s: section %s/%s is split", f.Key, f.Page, f.Section)
		}
		seen[at], prev = true, at
		if f.Row != "" {
			if s, ok := rowSection[f.Row]; ok && (s != at || prevRow != f.Row) {
				t.Errorf("%s: row %q is split or spans sections (%v, %v)", f.Key, f.Row, s, at)
			}
			rowSection[f.Row] = at
		}
		prevRow = f.Row
		if f.DependsOn != "" {
			want := Bool
			if f.DependsOnValue != "" {
				want = Enum
			}
			if d, ok := byKey[f.DependsOn]; !ok || d.Type != want || d.DependsOn != "" {
				t.Errorf("%s: depends on %q, want a top-level field of type %v", f.Key, f.DependsOn, want)
			}
		}
		if f.Unit != "" && f.Type != Int {
			t.Errorf("%s: a unit on a non-Int field", f.Key)
		}
		if strings.Contains(f.Title, "(seconds)") {
			t.Errorf("%s: title %q carries its unit", f.Key, f.Title)
		}
	}
	for at, n := range count {
		if n == 0 {
			t.Errorf("section %s/%s has no fields", at.page, at.section)
		}
	}
	// Every Int field measured in seconds says so with its unit.
	for _, f := range staticFields {
		if strings.HasSuffix(f.Key, "_seconds") && f.Unit != "s" {
			t.Errorf("%s: unit %q, want s", f.Key, f.Unit)
		}
	}
}

// listOf is a List field's value: the items of text, which has commas between them. "" stays
// an unset one.
func listOf(text string) string { return listText{}.decode(text) }

func TestPluginRegistriesField(t *testing.T) {
	tests := []struct {
		raw, want, issue string
	}{
		{raw: "", want: ""},
		{raw: "o/a, https://x.example/index.json", want: "o/a, https://x.example/index.json"},
		{raw: ",", want: ""},
		{raw: "o/a, http://x.example/index.json", want: "", issue: "plain http only for localhost"},
	}
	for _, tt := range tests {
		t.Run(tt.raw, func(t *testing.T) {
			r := resolve(map[string]string{KeyPluginRegistries: listOf(tt.raw)}, nil)
			if got := strings.Join(r.settings.Plugins.Registries, ", "); got != tt.want {
				t.Errorf("value = %q, want %q", got, tt.want)
			}
			var issue string
			for _, is := range r.issues {
				if is.Key == KeyPluginRegistries {
					issue = is.Message
				}
			}
			if (tt.issue == "") != (issue == "") || !strings.Contains(issue, tt.issue) {
				t.Errorf("issue = %q, want %q", issue, tt.issue)
			}
		})
	}
}

func TestBranchPrefix(t *testing.T) {
	tests := []struct {
		v, want string
		wantErr bool
	}{
		{v: "cf", want: "cf"},
		{v: "alex/wip/", want: "alex/wip"},
		{v: "team_a.b", want: "team_a.b"},
		{v: BranchPrefixNone, want: ""},
		{v: "a b", wantErr: true},
		{v: "-x", wantErr: true},
		{v: "a..b", wantErr: true},
		{v: "a//b", wantErr: true},
		{v: "x.lock", wantErr: true},
		{v: "/", wantErr: true},
		{v: "ü", wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.v, func(t *testing.T) {
			err := checkBranchPrefix(tt.v)
			if (err != nil) != tt.wantErr {
				t.Fatalf("checkBranchPrefix(%q) = %v", tt.v, err)
			}
			if got := (Projects{BranchPrefix: tt.v}).BranchPrefixValue(); err == nil && got != tt.want {
				t.Errorf("BranchPrefixValue = %q, want %q", got, tt.want)
			}
		})
	}
}

// The settings a page, a plugin or a thread may not change. A new one that names a program,
// a command or where code comes from belongs here.
func TestUserOnlyFields(t *testing.T) {
	want := []string{"plugins.pull_requests_view", "plugins.pull_request_view", "plugins.file_view", "plugins.diff_view", "plugins.projects_view", "plugins.project_view", "plugins.workspace_view", KeyBackgroundTabs, KeyPausedBackground, KeyUpdateChannel, KeyEmberAutonomy, KeyEmberInterruptions}
	var got []string
	for _, f := range staticFields {
		if f.UserOnly {
			got = append(got, f.Key)
		}
	}
	slices.Sort(want)
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Errorf("user-only fields = %v, want %v", got, want)
	}
}

// The settings whose change from a sandboxed thread or a page waits for the user's yes: they
// name a program that runs outside the sandbox, or where plugins come from. Taking one off lets
// a sandboxed thread past its sandbox; adding one has the user asked more often. Both are the
// user's decision (docs/PLUGIN-ACTIONS.md "What asks first").
func TestAskingFields(t *testing.T) {
	want := []string{KeyClaudePath, KeyGhPath, KeyEditorCommand, KeyPluginRegistries}
	var got []string
	for _, f := range staticFields {
		if f.Asks != "" {
			got = append(got, f.Key)
		}
		if f.Asks != "" && f.UserOnly {
			t.Errorf("%s asks the user and is the user's alone: a change from a thread is refused, never asked", f.Key)
		}
	}
	slices.Sort(want)
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Errorf("fields that ask = %v, want %v", got, want)
	}
}

// files.include_ignored: the default is the three patterns; a value without one of them
// stays as set (removing a default is not "unset"), an empty list is no patterns, and an
// invalid pattern is an issue that keeps the default.
func TestIncludeIgnoredField(t *testing.T) {
	byDefault := strings.Join(DefaultIncludeIgnored, ", ")
	tests := []struct {
		raw, want, issue string
	}{
		{raw: "", want: byDefault},
		{raw: "CLAUDE.local.md, .claude/settings.local.json", want: "CLAUDE.local.md, .claude/settings.local.json"},
		{raw: ",", want: ""},
		{raw: ".env*, docs/scratch/", want: ".env*, docs/scratch/"},
		{raw: ".env*, !x", want: byDefault, issue: "starts with !"},
		{raw: "/etc/hosts", want: byDefault, issue: "relative to the project"},
	}
	for _, tt := range tests {
		t.Run(tt.raw, func(t *testing.T) {
			r := resolve(map[string]string{KeyIncludeIgnored: listOf(tt.raw)}, nil)
			if got := strings.Join(r.settings.Files.IncludeIgnored, ", "); got != tt.want {
				t.Errorf("value = %q, want %q", got, tt.want)
			}
			var issue string
			for _, is := range r.issues {
				if is.Key == KeyIncludeIgnored {
					issue = is.Message
				}
			}
			if (tt.issue == "") != (issue == "") || !strings.Contains(issue, tt.issue) {
				t.Errorf("issue = %q, want %q", issue, tt.issue)
			}
		})
	}
}

// threads.snooze_events: the Until event menu's events.
func TestSnoozeEventsField(t *testing.T) {
	f := field(t, KeySnoozeEvents)
	if f.Page != PageGeneral || f.Section != "until-event" || f.Default != `["checks-done","review","merged"]` || f.Type != List {
		t.Errorf("field = %+v", f)
	}
	for _, tt := range []struct {
		in string
		ok bool
	}{
		{",", true}, {"checks-done, review, merged", true}, {"comment, closed, plugin:hello/tick", true},
		{"none", false}, {"checks-done review", false},
		{"changed", false}, {"checks-passed", false}, {"checks_done", false}, {"plugin:hello", false}, {"plugin:Hello/tick", false}, {"tick", false},
	} {
		if _, err := f.parse(listOf(tt.in)); (err == nil) != tt.ok {
			t.Errorf("parse(%q) err = %v, want ok %v", tt.in, err, tt.ok)
		}
	}
}

// The choices of Settings › Plugins › Default views come from hostkit.ViewRoles. The keys
// are in people's settings files, so they are written out here.
func TestDefaultPluginViews(t *testing.T) {
	keys := map[string]string{
		hostkit.ViewPRs: "plugins.pull_requests_view", hostkit.ViewPR: "plugins.pull_request_view", hostkit.ViewFile: "plugins.file_view",
		hostkit.ViewDiff: "plugins.diff_view", hostkit.ViewProjects: "plugins.projects_view",
		hostkit.ViewProject: "plugins.project_view", hostkit.ViewWorkspace: "plugins.workspace_view",
	}
	if len(keys) != len(hostkit.ViewRoles()) {
		t.Errorf("%d roles, and %d keys here", len(hostkit.ViewRoles()), len(keys))
	}
	for role, key := range keys {
		f := field(t, key)
		if f.Page != PagePlugins || f.Section != "views" || f.Type != String || f.Default != "" || !f.UserOnly {
			t.Errorf("%s = %+v", key, f)
		}
		r := resolve(map[string]string{key: "plugin.my-reviews.detail-2"}, nil)
		if got := r.settings.Plugins.Views[role]; got != "plugin.my-reviews.detail-2" || len(r.issues) > 0 {
			t.Errorf("%s = %q, %v", key, got, r.issues)
		}
		if got := Defaults().Plugins.Views[role]; got != "" {
			t.Errorf("%s is %q by default", key, got)
		}
		for _, bad := range []string{"plugin.queue", "plugin.x.show.y", "plugin.x..y", "plugin.X.y", "plugin.foo./bar", "foo.demo.queue"} {
			r = resolve(map[string]string{key: bad}, nil)
			if r.settings.Plugins.Views[role] != "" || len(r.issues) == 0 {
				t.Errorf("%s accepted %q", key, bad)
			}
		}
	}
}

func TestPluginBackgroundSettings(t *testing.T) {
	if r := resolve(nil, nil); r.settings.Plugins.BackgroundTabs != 3 || len(r.settings.Plugins.PausedBackground) != 0 {
		t.Fatal(r.settings.Plugins)
	}
	for _, tt := range []struct {
		limit, paused string
		valid         bool
	}{{"0", "", true}, {"5", "dashboard, my-monitor", true}, {"6", "", false},
		{"-1", "", false}, {"2", "a,,b", true}, {"1", "*", false}, {"3", "a/b", false}} {
		r := resolve(map[string]string{KeyBackgroundTabs: tt.limit, KeyPausedBackground: listOf(tt.paused)}, nil)
		if (len(r.issues) == 0) != tt.valid {
			t.Errorf("%+v: %v", tt, r.issues)
		}
	}
}
