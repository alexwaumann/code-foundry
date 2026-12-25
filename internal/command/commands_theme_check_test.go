package command_test

import (
	"context"
	"encoding/json"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/settings/settingstest"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/internal/theme"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// warningOnTint is a failing pair as the GUI reports it.
var warningOnTint = theme.ContrastIssue{
	Slot: "--cf-warning-text", Against: "--cf-warning-surface", Label: "--cf-warning-text on --cf-warning-surface over --cf-surface",
	Ratio: 3.96, Required: 4.5,
}

// fakeGUI reports on every user theme as the GUI does once its file changes: after a
// short delay, keyed by the file's version, with the issues given.
func fakeGUI(t *testing.T, themes *usertheme.Store, reports *theme.Reports, delay time.Duration, issues []theme.ContrastIssue, stale []theme.StalePin) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	t.Cleanup(func() { cancel(); <-done })
	go func() {
		defer close(done)
		tick := time.NewTicker(5 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			}
			for _, f := range themes.Snapshot().Themes {
				if rep, ok := reports.Get(f.ID); ok && rep.Version == f.Version() {
					continue
				}
				time.Sleep(delay)
				if err := reports.Publish(theme.Report{ID: f.ID, Version: f.Version(), Issues: issues, Stale: stale}); err != nil {
					t.Errorf("publish: %v", err)
				}
			}
		}
	}()
}

func newCheckEnv(t *testing.T, windows int) (themeEnv, *theme.Reports) {
	t.Helper()
	home := t.TempDir()
	store, err := settingstest.New(context.Background(), home, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	dir := filepath.Join(home, "themes")
	themes := usertheme.New(usertheme.Options{Dir: dir, Log: slog.New(slog.DiscardHandler)})
	themes.Load()
	themes.OnChange(func(s *usertheme.Snapshot) { store.SetThemes(s.Set()) })
	reports := theme.NewReports()
	reg := newRegistry()
	d := pageoptest.Deps()
	set := api.NewSettings(store)
	d.Settings, d.Themes, d.ThemeReports = set, themes, reports
	reg.SetData(pageData(t, d))
	if err := command.RegisterTheme(reg, command.ThemeDeps{
		Settings: set, Themes: themes, Emitter: &commandtest.Emitter{OpenWindows: windows},
		Reports: reports, ReportWait: 300 * time.Millisecond,
	}); err != nil {
		t.Fatal(err)
	}
	return themeEnv{reg: reg, settings: store, themes: themes, dir: dir}, reports
}

func TestThemeSaveContrast(t *testing.T) {
	stale := []theme.StalePin{{Slot: "--cf-sidebar", Pinned: "#0b141c", Basis: "#11111b", Derived: "#181825"}}
	many := make([]theme.ContrastIssue, 8)
	for i := range many {
		many[i] = warningOnTint
	}
	tests := []struct {
		name    string
		windows int
		gui     bool // a fake GUI reports
		delay   time.Duration
		uctx    command.Context
		issues  []theme.ContrastIssue
		stale   []theme.StalePin
		want    []string
		checked bool
	}{
		{name: "no app open: not checked, no wait", want: []string{"contrast: not checked (the app is not open)"}},
		{name: "the app reports: ok", windows: 1, gui: true, checked: true, want: []string{"pinned: 2 slots\ncontrast: ok\nstale pins: 0\nwritten to: "}},
		{name: "the app reports issues and a stale pin", windows: 1, gui: true, issues: []theme.ContrastIssue{warningOnTint}, stale: stale, checked: true,
			want: []string{"contrast: 1 issue — warning-text on warning-surface over surface 3.9:1 (needs 4.5)",
				"stale pins: 1 — sidebar (pinned #0b141c when its rule gave #11111b; it gives #181825 now)"}},
		{name: "many issues: the first few and theme check", windows: 1, gui: true, issues: many, checked: true,
			want: []string{"contrast: 8 issues — warning-text", ", and 2 more (theme list ocean-dusk lists every one)"}},
		{name: "a slow report arrives within the wait", windows: 1, gui: true, delay: 100 * time.Millisecond, checked: true, want: []string{"contrast: ok"}},
		{name: "the app never reports", windows: 1,
			want: []string{"contrast: not checked yet (the app has not reported on this version yet; theme list ocean-dusk in a moment)"}},
		{name: "from the app's editor: no wait", windows: 1, uctx: command.Context{Window: true, ActiveView: "themes"},
			want: []string{"contrast: shown in the Themes page's editor"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			env, reports := newCheckEnv(t, tt.windows)
			if tt.gui {
				fakeGUI(t, env.themes, reports, tt.delay, tt.issues, tt.stale)
			}
			start := time.Now()
			res, err := env.invoke(t, tt.uctx, "theme.save", map[string]string{"data": string(oceanDusk(t))})
			if err != nil {
				t.Fatal(err)
			}
			for _, w := range tt.want {
				if !strings.Contains(res.Message, w) {
					t.Errorf("message lacks %q:\n%s", w, res.Message)
				}
			}
			if took := time.Since(start); !tt.gui && tt.windows == 0 && took > 200*time.Millisecond {
				t.Errorf("waited %v with no app open", took)
			}
			out := res.JSON.(pageapi.ThemeSaved)
			if c := out.Theme.Contrast; c == nil || c.Checked != tt.checked || out.Theme.ID != "ocean-dusk" || out.Theme.Version == "" || len(c.Issues) != len(tt.issues) {
				t.Errorf("contrast = %+v", c)
			}
		})
	}
}

// theme list with one of the user's themes prints its file, and the app's check of it on stderr.
func TestThemeCheck(t *testing.T) {
	env, reports := newCheckEnv(t, 1)
	if _, err := env.invoke(t, command.Context{}, "theme.save", map[string]string{"data": string(oceanDusk(t))}); err != nil {
		t.Fatal(err)
	}
	f, _ := env.themes.Snapshot().Get("ocean-dusk")
	second := warningOnTint
	second.Slot, second.Against, second.Label, second.Ratio, second.Required = "--cf-text", "--cf-surface", "--cf-text on --cf-surface", 6.2, 7
	if err := reports.Publish(theme.Report{ID: "ocean-dusk", Version: f.Version(), Issues: []theme.ContrastIssue{warningOnTint, second}}); err != nil {
		t.Fatal(err)
	}
	res, err := env.invoke(t, command.Context{ActiveThreadID: "s-1"}, "theme.list", map[string]string{"theme": "ocean-dusk"})
	if err != nil {
		t.Fatal(err)
	}
	want := "contrast: 2 issues\n  warning-text on warning-surface over surface 3.9:1 (needs 4.5)\n  text on surface 6.2:1 (needs 7)\nstale pins: 0"
	if got := strings.Join(res.Warnings, "\n"); got != want || !strings.HasPrefix(res.Message, "{\n  \"id\": \"ocean-dusk\"") {
		t.Errorf("warnings:\n%s\nwant:\n%s\nmessage %s", got, want, res.Message)
	}
	if js, _ := json.Marshal(res.JSON); !strings.Contains(string(js), `"checked":true`) || !strings.Contains(string(js), `"against":"--cf-warning-surface"`) {
		t.Errorf("json = %s", js)
	}
	// A report on an older version is not this file's.
	if _, err := env.invoke(t, command.Context{}, "theme.save", map[string]string{"data": strings.Replace(string(oceanDusk(t)), `"#5fb3b3"`, `"#6fc3c3"`, 1)}); err != nil {
		t.Fatal(err)
	}
	res, err = env.invoke(t, command.Context{}, "theme.list", map[string]string{"theme": "ocean-dusk"})
	if err != nil || !strings.Contains(strings.Join(res.Warnings, "\n"), "contrast: not checked yet") {
		t.Errorf("after an edit: %q, %v", res.Warnings, err)
	}
	// Only the user's themes are checked.
	res, err = env.invoke(t, command.Context{}, "theme.list", map[string]string{"theme": "nord"})
	if js, _ := json.Marshal(res.JSON); err != nil || len(res.Warnings) > 0 || strings.Contains(string(js), `"contrast"`) {
		t.Errorf("a curated theme: %s, %q, %v", js, res.Warnings, err)
	}
}

// TestThemeCheckRefusals: a value that is not one of the user's themes is refused in words
// that read right with no themes of their own, never "want one of , got" (theme restore).
func TestThemeCheckRefusals(t *testing.T) {
	tests := []struct {
		name, theme string
		saved       bool
		want        string
	}{
		{name: "no themes of your own", theme: "ocean-dusk", want: `argument "theme": no theme "ocean-dusk" among yours (theme list marks them)`},
		{name: "a curated theme, none of your own", theme: "nord", want: `argument "theme": Nord ("nord") is a curated theme; theme open nord copies it to edit`},
		{name: "an unknown theme beside yours", theme: "dawn", saved: true, want: `argument "theme": no theme "dawn" among yours (theme list marks them)`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			env, _ := newCheckEnv(t, 0)
			if tt.saved {
				if _, err := env.invoke(t, command.Context{}, "theme.save", map[string]string{"data": string(oceanDusk(t))}); err != nil {
					t.Fatal(err)
				}
			}
			_, err := env.invoke(t, command.Context{}, "theme.restore", map[string]string{"theme": tt.theme, "version": "v1"})
			if err == nil || !strings.HasSuffix(err.Error(), tt.want) {
				t.Errorf("err = %v, want it to end %q", err, tt.want)
			}
		})
	}
}

func TestThemeReport(t *testing.T) {
	env, reports := newCheckEnv(t, 1)
	report := func(c command.Context, raw string) error {
		_, err := env.reg.Invoke(context.Background(), c, "theme.report", map[string]string{"reports": raw})
		return err
	}
	stale := theme.StalePin{Slot: "--cf-sidebar", Pinned: "#0b141c", Basis: "#11111b", Derived: "#181825"}
	one, _ := json.Marshal([]theme.Report{{ID: "ocean-dusk", Version: "ab12", Issues: []theme.ContrastIssue{warningOnTint}, Stale: []theme.StalePin{stale}}})
	tests := []struct {
		name string
		ctx  command.Context
		raw  string
		ok   bool
	}{
		{"one", inWindow, string(one), true},
		{"several, on connect", inWindow, `[{"id":"a","version":"1"},{"id":"b","version":"2"}]`, true},
		{"a bad slot refuses the batch", inWindow, `[{"id":"c","version":"1"},{"id":"d","version":"1","issues":[{"slot":"--cf-nope","against":"--cf-surface","ratio":2,"required":3}]}]`, false},
		{"a bad version", inWindow, `[{"id":"e","version":"v1"}]`, false},
		{"no JSON", inWindow, `ocean`, false},
		{"the CLI", command.Context{}, `[{"id":"f","version":"1"}]`, false},
		{"a thread", command.Context{Thread: "s-1", ActiveView: "thread"}, `[{"id":"g","version":"1"}]`, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if err := report(tt.ctx, tt.raw); (err == nil) != tt.ok {
				t.Fatalf("err %v, want ok %v", err, tt.ok)
			}
		})
	}
	got, ok := reports.Get("ocean-dusk")
	if !ok || got.Version != "ab12" || len(got.Issues) != 1 || got.Issues[0] != warningOnTint || len(got.Stale) != 1 || got.Stale[0] != stale {
		t.Errorf("kept %+v, %v", got, ok)
	}
	for _, id := range []string{"c", "f", "g"} {
		if _, ok := reports.Get(id); ok {
			t.Errorf("kept %s, of a refused call", id)
		}
	}
}
