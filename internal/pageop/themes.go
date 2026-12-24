package pageop

import (
	"context"
	"maps"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/internal/theme"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ThemeList, themeList{d}) })
}

// UserThemes is the user's own themes (*usertheme.Store).
type UserThemes interface {
	Dir() string
	Path(id string) string
	Snapshot() *usertheme.Snapshot
	Get(id string) (f theme.File, user bool, err error)
}

// themeList is the app's themes and the user's, or one of them.
type themeList struct{ Deps }

func (themeList) Normalize(a *pageapi.ThemeListArgs) error {
	if a.Theme = strings.TrimSpace(a.Theme); a.Theme != "" && !theme.ValidID(a.Theme) {
		return pageapi.Errorf(pageapi.Invalid, "expected a theme's id")
	}
	return nil
}

func (t themeList) Read(ctx context.Context, a pageapi.ThemeListArgs) (out pageapi.Themes, err error) {
	in, err := t.themeSettings(ctx)
	if err != nil {
		return out, err
	}
	snap := t.Themes.Snapshot()
	out = pageapi.Themes{
		Scheme: pageapi.ThemePreference(in[settings.KeyTheme]), Dark: in[settings.KeyThemeDark], Light: in[settings.KeyThemeLight], Dir: t.Themes.Dir(),
	}
	mine := func(id string) bool { return a.Theme == "" || id == a.Theme }
	for _, f := range snap.Themes {
		if mine(f.ID) {
			out.Themes = append(out.Themes, t.themeRecord(f, true, snap, in))
		}
	}
	for _, c := range theme.Themes() {
		if f, ok := theme.Curated(c.ID); ok && mine(f.ID) && !slices.ContainsFunc(out.Themes, func(t pageapi.Theme) bool { return t.ID == f.ID }) {
			out.Themes = append(out.Themes, t.themeRecord(f, false, snap, in))
		}
	}
	if a.Theme != "" && len(out.Themes) == 0 {
		return pageapi.Themes{}, notFound("theme", a.Theme)
	}
	for _, i := range snap.Issues {
		out.Issues = append(out.Issues, pageapi.ThemeFileIssue{File: i.File, Message: i.Message})
	}
	return out, nil
}

// The settings say which themes are in use, and a window says what it found in the user's.
func (t themeList) Changes(pageapi.ThemeListArgs) []plugin.Change {
	return []plugin.Change{plugin.On[usertheme.Changed](t.Bus, nil), plugin.On[settings.Changed](t.Bus, nil), plugin.From(t.themeReported)}
}

// themeSettings are the settings' values.
func (d Deps) themeSettings(ctx context.Context) (map[string]string, error) {
	res, err := plain(d.Settings.Get(ctx))
	return res.GetValues(), err
}

// themeRecord is a theme as every read gives it.
func (d Deps) themeRecord(f theme.File, user bool, snap *usertheme.Snapshot, in map[string]string) pageapi.Theme {
	b := f.Base
	out := pageapi.Theme{
		ID: f.ID, Name: f.Name, Scheme: pageapi.ThemeScheme(f.Scheme), User: user, Pair: f.Pair, From: f.From, CreatedBy: f.CreatedBy, Source: f.Source,
		Selected: f.ID == in[map[string]string{theme.SchemeDark: settings.KeyThemeDark, theme.SchemeLight: settings.KeyThemeLight}[f.Scheme]],
		Base: pageapi.ThemeBase{
			Canvas: b.Canvas, Surface: b.Surface, Text: b.Text, Accent: b.Accent, Success: b.Success, Warning: b.Warning, Error: b.Error, Info: b.Info,
			Highlight: b.Highlight, Link: b.Link,
			Terminal: pageapi.ThemeTerminal{
				Foreground: b.Terminal.Foreground, Cursor: b.Terminal.Cursor, CursorText: b.Terminal.CursorText, Selection: b.Terminal.Selection, Ansi: b.Terminal.ANSI,
			},
		},
		Version: f.Version(),
	}
	for _, slot := range slices.Sorted(maps.Keys(f.Overrides)) {
		out.Overrides = append(out.Overrides, pageapi.ThemeSlot{Slot: slot, Color: f.Overrides[slot]})
	}
	if user {
		out.Path, out.History = d.Themes.Path(f.ID), snap.History[f.ID]
		out.Contrast = d.themeContrast(f)
	}
	return out
}

// themeContrast is what the app's window found in f, one of the user's themes, in this version.
func (d Deps) themeContrast(f theme.File) *pageapi.ThemeContrast {
	out := &pageapi.ThemeContrast{Issues: []pageapi.ThemeContrastGap{}, Stale: []pageapi.ThemeStaleSlot{}}
	rep, ok := d.ThemeReports.Get(f.ID)
	if !ok || rep.Version != f.Version() {
		return out
	}
	out.Checked = true
	for _, i := range rep.Issues {
		out.Issues = append(out.Issues, pageapi.ThemeContrastGap(i))
	}
	for _, s := range rep.Stale {
		out.Stale = append(out.Stale, pageapi.ThemeStaleSlot(s))
	}
	return out
}

// themeReported is a change whenever a window has told what it found.
func (d Deps) themeReported(ctx context.Context, changed func()) error {
	next := d.ThemeReports.Next()
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-next:
				next = d.ThemeReports.Next() // before the read, so that none is missed after it
				changed()
			}
		}
	}()
	return nil
}
