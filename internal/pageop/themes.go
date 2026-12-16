package pageop

import (
	"context"
	"maps"
	"slices"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/internal/theme"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ThemeList, themeList{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ThemeGet, themeGet{d}) })
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.ThemeCheck, themeCheck{d}) })
}

// UserThemes is the user's own themes (*usertheme.Store).
type UserThemes interface {
	Dir() string
	Path(id string) string
	Snapshot() *usertheme.Snapshot
	Get(id string) (f theme.File, user bool, err error)
}

// themeList is the app's themes and the user's.
type themeList struct{ Deps }

func (themeList) Normalize(*pageapi.None) error { return nil }

func (t themeList) Read(ctx context.Context, _ pageapi.None) (out pageapi.Themes, err error) {
	in, err := t.themeSettings(ctx)
	if err != nil {
		return out, err
	}
	snap := t.Themes.Snapshot()
	out = pageapi.Themes{
		Scheme: pageapi.ThemePreference(in[settings.KeyTheme]), Dark: in[settings.KeyThemeDark], Light: in[settings.KeyThemeLight], Dir: t.Themes.Dir(),
	}
	for _, f := range snap.Themes {
		out.Themes = append(out.Themes, t.themeRecord(f, true, snap, in))
	}
	for _, c := range theme.Themes() {
		if f, ok := theme.Curated(c.ID); ok {
			out.Themes = append(out.Themes, t.themeRecord(f, false, snap, in))
		}
	}
	for _, i := range snap.Issues {
		out.Issues = append(out.Issues, pageapi.ThemeFileIssue{File: i.File, Message: i.Message})
	}
	return out, nil
}

func (t themeList) Changes(pageapi.None) []plugin.Change { return t.themesChanged() }

// themeGet is one of them.
type themeGet struct{ Deps }

func (themeGet) Normalize(a *pageapi.ThemeArgs) error { return normalizeTheme(a) }

func normalizeTheme(a *pageapi.ThemeArgs) error {
	if a.ID = strings.TrimSpace(a.ID); !theme.ValidID(a.ID) {
		return pageapi.Errorf(pageapi.Invalid, "expected a theme's id")
	}
	return nil
}

func (t themeGet) Read(ctx context.Context, a pageapi.ThemeArgs) (pageapi.Theme, error) {
	in, err := t.themeSettings(ctx)
	if err != nil {
		return pageapi.Theme{}, err
	}
	f, user, err := t.Themes.Get(a.ID)
	if err != nil {
		return pageapi.Theme{}, notFound("theme", a.ID)
	}
	return t.themeRecord(f, user, t.Themes.Snapshot(), in), nil
}

func (t themeGet) Changes(pageapi.ThemeArgs) []plugin.Change { return t.themesChanged() }

// themesChanged: the settings say which themes are in use.
func (d Deps) themesChanged() []plugin.Change {
	return []plugin.Change{plugin.On[usertheme.Changed](d.Bus, nil), plugin.On[settings.Changed](d.Bus, nil)}
}

// themeSettings are the settings' values.
func (d Deps) themeSettings(ctx context.Context) (map[string]string, error) {
	res, err := answer(d.Settings.Get(ctx, connect.NewRequest(&v1.GetSettingsRequest{})))
	return res.GetSettings().GetValues(), err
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
	}
	return out
}

// themeCheck is what the app's window found about one of the user's.
type themeCheck struct{ Deps }

func (themeCheck) Normalize(a *pageapi.ThemeArgs) error { return normalizeTheme(a) }

func (t themeCheck) Read(_ context.Context, a pageapi.ThemeArgs) (out pageapi.ThemeContrast, err error) {
	f, ok := t.Themes.Snapshot().Get(a.ID)
	if !ok {
		if theme.IsCurated(a.ID) {
			return out, pageapi.Errorf(pageapi.NotFound, "%s is the app's own theme, and only the user's are checked", a.ID)
		}
		return out, notFound("theme", a.ID)
	}
	out.ID, out.Version = f.ID, f.Version()
	rep, ok := t.ThemeReports.Get(f.ID)
	if !ok || rep.Version != out.Version {
		return out, nil
	}
	out.Checked = true
	for _, i := range rep.Issues {
		out.Issues = append(out.Issues, pageapi.ThemeContrastGap(i))
	}
	for _, s := range rep.Stale {
		out.Stale = append(out.Stale, pageapi.ThemeStaleSlot(s))
	}
	return out, nil
}

func (t themeCheck) Changes(pageapi.ThemeArgs) []plugin.Change {
	return []plugin.Change{plugin.On[usertheme.Changed](t.Bus, nil), plugin.From(t.themeReported)}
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
