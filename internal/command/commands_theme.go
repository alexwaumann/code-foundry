package command

import (
	"context"
	"errors"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/undo"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/internal/theme"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The theme settings (internal/store/settings, which imports this package, so the keys
// are repeated here): the scheme and the theme of each scheme.
const (
	keyThemeScheme = "appearance.theme"
	keyThemeDark   = "appearance.theme_dark"
	keyThemeLight  = "appearance.theme_light"
)

// themeSlotKey is each scheme's setting.
var themeSlotKey = map[string]string{theme.SchemeDark: keyThemeDark, theme.SchemeLight: keyThemeLight}

// ThemeBackend is the user's own themes, the theme files in the themes
// directory, as the theme.* commands read and write them. *usertheme.Store
// implements it.
type ThemeBackend interface {
	// Dir is the themes directory.
	Dir() string
	Snapshot() *usertheme.Snapshot
	// Get returns a user theme (user true) or a curated one.
	Get(id string) (f theme.File, user bool, err error)
	Save(f theme.File) (usertheme.Saved, error)
	Duplicate(id, name, createdBy string) (usertheme.Saved, error)
	// Restore puts back a kept version of a user theme.
	Restore(id, version string) (usertheme.Saved, error)
	// PutBack puts back what a save changed in a slot, only while it still stands as the save
	// left it (a card's Undo, commands_theme_undo.go).
	PutBack(c usertheme.Change, slots usertheme.Slots) (restored usertheme.Saved, done bool, err error)
	Delete(id string) (theme.File, error)
	// DeleteFile removes a file that did not load, by its name or the id of its name.
	DeleteFile(name string) (usertheme.Issue, error)
}

var _ ThemeBackend = (*usertheme.Store)(nil)

// themeJSON is the --json of a verb that puts a theme in use: the theme as theme.list has it.
var themeJSON = reflect.TypeFor[pageapi.Theme]()

// readTheme is the theme id as theme.list has it now.
func readTheme(ctx context.Context, r *Registry, id string) (pageapi.Theme, error) {
	list, err := readOperation[pageapi.Themes](ctx, r, "theme.list", pageapi.ThemeListArgs{Theme: id})
	if err == nil && len(list.Themes) != 1 {
		err = fmt.Errorf("%d themes %s", len(list.Themes), id)
	}
	if err != nil {
		return pageapi.Theme{}, err
	}
	return list.Themes[0], nil
}

// themeResult is theme id: msg, and the theme as theme.list has it now.
func themeResult(ctx context.Context, r *Registry, msg, id string) (Result, error) {
	res := Result{Message: msg}
	t, err := readTheme(ctx, r, id)
	if err != nil {
		return readFailed(res, "theme.list", err), nil
	}
	res.JSON = t
	return res, nil
}

// themeSavedResult is res of a saved theme with pageapi.ThemeSaved: the theme with the app's check of
// it, as theme.list has it now. The theme is saved whatever it gives (changed).
func themeSavedResult(ctx context.Context, r *Registry, res Result, s usertheme.Saved, applied bool) Result {
	t, err := readTheme(ctx, r, s.File.ID)
	if err != nil {
		return readFailed(res, "theme.list", err)
	}
	res.JSON = pageapi.ThemeSaved{Theme: t, Replaced: s.Replaced, Applied: applied}
	return res
}

// themeCaller is the thread a theme write comes from: the CLI's thread
// ($CODE_FOUNDRY_THREAD; ActiveView is empty only there), "" for the user's own terminal
// or the GUI.
func themeCaller(uctx Context) string { return askingThread(uctx) }

// themeErr maps the store's errors onto the command's.
func themeErr(arg string, err error) error {
	switch {
	case connect.CodeOf(err) != connect.CodeUnknown:
		return err
	case errors.Is(err, theme.ErrInvalid):
		return InvalidArg(arg, "the theme does not validate: %s", strings.TrimPrefix(err.Error(), theme.ErrInvalid.Error()+": "))
	case errors.Is(err, usertheme.ErrCurated):
		return InvalidArg(arg, "%s", strings.TrimPrefix(err.Error(), usertheme.ErrCurated.Error()+": "))
	case errors.Is(err, usertheme.ErrNotFound):
		return connect.NewError(connect.CodeNotFound, err)
	}
	return Failed(err)
}

// ThemeDeps are the theme.* commands' dependencies.
type ThemeDeps struct {
	// Settings holds the slots (appearance.theme_dark / theme_light). Required.
	Settings SettingsBackend
	// Themes is the user's theme files; nil: the catalog only.
	Themes ThemeBackend
	// Cards puts a theme card in the thread a theme.save runs
	// from; nil: no card.
	Cards ThemeCardShower
	// Emitter shows the toast for a theme a thread applied, and counts the app windows
	// that could report on a saved theme's contrast; nil: none.
	Emitter Emitter
	// Reports is the GUI's contrast reports on the user's themes (theme.Reports); nil:
	// theme save and theme list say nothing was checked.
	Reports ThemeReports
	// ReportWait bounds the wait for a report on a file just written; 0:
	// DefaultThemeReportWait.
	ReportWait time.Duration
	// Showing is the scheme the app's window shows now (the GUI's published theme), for
	// a "system" scheme; ok false while no window has published one. Nil: unknown.
	Showing func() (scheme string, ok bool)
}

// RegisterTheme registers the theme.* commands but theme.open: list, set (the
// appearance.theme_dark / theme_light settings), and save, restore and delete (the user's own
// themes). The settings store validates a slot against the themes and the scheme; the theme args
// list the ids (the user's included, again at every call), so the palette offers a pick list,
// and a value that is not one says why. Without themes (nil) only the curated catalog is known
// and the user-theme verbs fail Unimplemented.
func RegisterTheme(r *Registry, d ThemeDeps) error {
	b, themes := d.Settings, d.Themes
	values := func(ctx context.Context) (map[string]string, error) {
		res, err := b.Get(ctx)
		if err != nil {
			return nil, err
		}
		return res.GetValues(), nil
	}
	set := themeSet(themes)
	needThemes := func() error {
		if themes == nil {
			return connect.NewError(connect.CodeUnimplemented, errors.New("this daemon has no user themes"))
		}
		return nil
	}
	userIDs := userThemeIDs(themes)
	showing := func(vals map[string]string) string { return themeShowing(d, vals) }
	// slotShows says what a scheme's slot shows in vals.
	slotShows := func(vals map[string]string, scheme string) (string, string) {
		t, _ := set().ByID(vals[themeSlotKey[scheme]])
		msg := fmt.Sprintf("%s theme = %s (%s)", scheme, t.Name, t.ID) + themeSchemeNote(vals[keyThemeScheme], showing(vals), scheme)
		return msg, t.ID
	}
	// setSlot writes a scheme's slot and says what it shows now.
	setSlot := func(ctx context.Context, scheme, id string) (string, string, error) {
		res, err := b.Update(ctx, map[string]string{themeSlotKey[scheme]: id})
		if err != nil {
			return "", "", err
		}
		msg, id := slotShows(res.GetValues(), scheme)
		return msg, id, nil
	}
	anyTheme := ArgSpec{Name: "theme", Type: Enum, Required: true, Positional: true,
		EnumFunc: func() []string {
			ts := set().Themes()
			ids := make([]string, len(ts))
			for i, t := range ts {
				ids[i] = t.ID
			}
			return ids
		},
		EnumMiss: func(v string) error { return fmt.Errorf("no theme %q (theme list prints the ids)", v) }}
	return r.RegisterAll(
		Command{
			Name:      "theme.list",
			JSON:      reflect.TypeFor[pageapi.Themes](),
			NoPalette: true,
			ReadOnly:  true,
			Title:     "List Themes",
			Description: "Print every color theme by scheme, yours first, marking the ones in use. Yours show the theme each was copied from. " +
				"With a theme, print its file as JSON, the format theme save reads; for one of yours the app's contrast check of it follows, " +
				"on stderr. The app checks a theme when its file changes; with the app closed nothing is checked.",
			Category:     "Settings",
			NoKeybinding: true,
			Args:         []ArgSpec{withDescription(optional(anyTheme), "A theme id: print that one (default: all)")},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				vals, err := values(ctx)
				if err != nil {
					return Result{}, err
				}
				id := a.String("theme")
				list, err := readOperation[pageapi.Themes](ctx, r, "theme.list", pageapi.ThemeListArgs{Theme: id})
				if err != nil {
					return Result{}, err
				}
				if id == "" {
					return Result{Message: themeList(vals, showing(vals), set(), themes), JSON: list}, nil
				}
				if err := needThemes(); err != nil {
					return Result{}, err
				}
				f, user, err := themes.Get(id)
				if err != nil {
					return Result{}, themeErr("theme", err)
				}
				res := Result{Message: strings.TrimRight(string(f.Marshal()), "\n")}
				if user {
					res.Warnings = themeCheck(ctx, d, f, true).lines(true)
					// After the wait, which let the app's report on it come in.
					if list, err = readOperation[pageapi.Themes](ctx, r, "theme.list", pageapi.ThemeListArgs{Theme: id}); err != nil {
						return Result{}, err
					}
				}
				res.JSON = list
				return res, nil
			},
		},
		Command{
			Name:        "theme.set",
			Page:        &PageAction{Changes: []string{"settings.get", "theme.list"}},
			JSON:        themeJSON,
			Title:       "Set Theme",
			Description: "Use a theme, a curated one or one of yours, for its scheme: the dark slot for a dark theme, the light slot for a light one. Run theme list for the ids.",
			Category:    "Settings",
			Args:        []ArgSpec{withDescription(anyTheme, "A theme id, e.g. "+theme.Default(theme.SchemeDark))},
			Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
				t, ok := set().ByID(a.String("theme"))
				if !ok {
					return Result{}, InvalidArg("theme", "no theme %q (theme list prints the ids)", a.String("theme"))
				}
				// A card's Undo: the slot goes back only while it shows what the save left there.
				if c, back, err := undoingTheme(ctx); err != nil || back {
					if err != nil {
						return Result{}, Failed(err)
					}
					if err := needThemes(); err != nil {
						return Result{}, err
					}
					if _, _, err := themes.PutBack(c, themeSlots{ctx, b}); err != nil {
						return Result{}, themeErr("theme", err)
					}
					vals, err := values(ctx)
					if err != nil {
						return Result{}, err
					}
					msg, id := slotShows(vals, c.Scheme)
					return themeResult(ctx, r, msg, id)
				}
				msg, id, err := setSlot(ctx, t.Scheme, t.ID)
				if err != nil {
					return Result{}, err
				}
				return themeResult(ctx, r, msg, id)
			},
		},
		Command{
			Name: "theme.save",
			// thread.read: a thread's save puts its card in the thread.
			Page:      &PageAction{Changes: []string{"settings.get", "theme.list", "thread.read", "undo.list"}},
			Undo:      themeSaveUndo(d, set),
			JSON:      reflect.TypeFor[pageapi.ThemeSaved](),
			NoPalette: true,
			Title:     "Save Theme File",
			Description: "Save a theme file as one of your themes. It replaces yours with the same id (the version it replaces is kept for Undo); a curated id is refused. " +
				"From a thread, the file records the thread as createdBy, and replacing a theme the thread did not make needs --replace. " +
				"--apply also makes it the dark or light theme, per its scheme.",
			Category:     "Settings",
			NoKeybinding: true,
			Args: []ArgSpec{
				// A page gives the file's contents, as data: what it may read is file.read's to say.
				notForPages(ArgSpec{Name: "file", Type: Path, Description: "The theme file (JSON) to read"}),
				{Name: "data", Type: String, FileOrStdin: true, Description: "The theme file itself, its JSON, instead of --file" + FileInput},
				{Name: "apply", Type: Bool, Description: "Also set it as the dark or light theme, per its scheme"},
				{Name: "replace", Type: Bool, Description: "From a thread: replace a theme with this id that the thread did not make (once the user asked to change it)"},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if err := needThemes(); err != nil {
					return Result{}, err
				}
				data, arg, err := themeInput(a)
				if err != nil {
					return Result{}, err
				}
				f, err := theme.ParseFile(data)
				if err != nil {
					return Result{}, themeErr(arg, err)
				}
				by := themeCaller(uctx)
				// The slots before the save: what a thread's card puts back on Undo.
				vals, verr := values(ctx)
				before := ""
				if verr == nil {
					before = vals[themeSlotKey[f.Scheme]]
				}
				// The file before it, to tell a recolour from a save that changes no colour.
				was, existed := themes.Snapshot().Get(f.ID)
				if existed {
					if err := themeSaveGuard(by, was, f, vals, a.Bool("replace"), set()); err != nil {
						return Result{}, err
					}
				}
				switch {
				case existed && by != "":
					f.CreatedBy = was.CreatedBy // who made it stays
				case by != "":
					f.CreatedBy = by
				}
				// A thread's card offers what the save changed in the slot: recorded before the
				// act, which writes two files (the theme, then the slot).
				var change *usertheme.Change
				var warnings []string
				if by != "" {
					change = themeChangeOf(a.Bool("apply"), before, was, existed, f)
					warnings = themeRecord(ctx, change)
				}
				saved, err := themes.Save(f)
				if err != nil {
					undo.Happened(ctx)
					return Result{}, themeErr(arg, err)
				}
				lines := themeSaved(saved, set())
				var applyErr error
				appliedNow := false
				if a.Bool("apply") {
					msg, _, err := setSlot(ctx, saved.File.Scheme, saved.File.ID)
					if err != nil {
						applyErr = err
					} else {
						appliedNow = true
						lines = append(lines, "applied: "+msg)
					}
				}
				if by != "" {
					// The card says applied when the slot shows the theme; the toast only
					// when the save changed what the slot shows: another theme, or new
					// colours. A save that only sets pair repaints nothing.
					applied := (a.Bool("apply") && applyErr == nil) || before == saved.File.ID
					repaint := before != saved.File.ID || !existed || !theme.SameColours(was, saved.File)
					prev := themeUndoOf(applied, before, was, existed, saved, set())
					undoID := themeHappened(ctx, change, applied, saved)
					warnings = append(warnings, showThemeCard(ctx, d, by, saved.File, applied, prev, undoID, applied && repaint)...)
				}
				// Last, so the card and the window's repaint do not wait on it. From the
				// app (its editor) there is no wait: the editor shows the report itself.
				check := themeCheck(ctx, d, saved.File, uctx.ActiveView == "")
				lines = slices.Insert(lines, themeContrastAt, check.lines(false)...)
				if applyErr != nil {
					// Saved, but not applied: both, so a retry is not read as a new save.
					lines = append(append(lines, warnings...), "not applied: "+strings.TrimPrefix(errMessage(applyErr), "invalid settings: "))
					return Result{}, Failed(errors.New(strings.Join(lines, "\n")))
				}
				return themeSavedResult(ctx, r, Result{Message: strings.Join(lines, "\n"), Warnings: warnings}, saved, appliedNow), nil
			},
		},
		Command{
			Name:      "theme.restore",
			Page:      &PageAction{Changes: []string{"settings.get", "theme.list"}},
			JSON:      reflect.TypeFor[pageapi.ThemeSaved](),
			NoPalette: true,
			Title:     "Restore Theme Colors",
			Description: "Put back an earlier version of one of your themes: each save keeps the version it replaces (the last 10). " +
				"A theme card's Undo runs it when the save changed the colors of the theme in use.",
			Category:     "Settings",
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "theme", Type: Enum, EnumFunc: userIDs, EnumMiss: userThemeMiss(set), Required: true, Positional: true, Description: "One of your themes' ids"},
				{Name: "version", Type: String, Required: true, Description: "The version to put back (a theme card's previous_version)"},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if err := needThemes(); err != nil {
					return Result{}, err
				}
				var saved usertheme.Saved
				// A card's Undo: the colours go back only while the theme has the save's.
				c, back, err := undoingTheme(ctx)
				switch {
				case err != nil:
					return Result{}, Failed(err)
				case back:
					var done bool
					saved, done, err = themes.PutBack(c, themeSlots{ctx, b})
					if err == nil && !done { // as before already
						return themeResult(ctx, r, fmt.Sprintf("%s has its earlier colors", c.Theme), c.Theme)
					}
				default:
					saved, err = themes.Restore(a.String("theme"), a.String("version"))
				}
				if err != nil {
					return Result{}, themeErr("version", err)
				}
				lines := themeSaved(saved, set())
				lines[0] = fmt.Sprintf("restored %s (%s) to an earlier version", saved.File.Name, saved.File.ID)
				lines = slices.Insert(lines, themeContrastAt, themeCheck(ctx, d, saved.File, uctx.ActiveView == "").lines(false)...)
				return themeSavedResult(ctx, r, Result{Message: strings.Join(lines, "\n")}, saved, false), nil
			},
		},
		themeDeleteCommand(d, values, set, setSlot),
		themeReportCommand(d),
	)
}

// themeSaveGuard refuses a save over the existing theme was that would lose something: from
// a thread, a theme it did not make without --replace (theme-fuzz-daemon, model 3); and a
// change of scheme while a slot of the old scheme shows the theme (files 1: the slot would
// drop to its fallback without a word).
func themeSaveGuard(by string, was, f theme.File, vals map[string]string, replace bool, set theme.Set) error {
	if by != "" && was.CreatedBy != by && !replace {
		maker := "one the user made"
		if was.CreatedBy != "" {
			maker = "made by thread " + was.CreatedBy
		}
		return InvalidArg("replace", "%s is a theme this thread did not make (%s): save under another id, "+
			"or pass --replace once the user asked to change that theme (the version it replaces is kept for Undo)", themeName(set, was.ID), maker)
	}
	if was.Scheme != f.Scheme && vals != nil && vals[themeSlotKey[was.Scheme]] == was.ID {
		return InvalidArg("file", "%s is your %s theme; a %s theme needs another id (or first put the %s slot on another theme: theme set <id>)",
			was.ID, was.Scheme, f.Scheme, was.Scheme)
	}
	return nil
}

// themeUndo is what a theme card's Undo puts back: another theme (id), or this theme's
// replaced version (id is the theme's own, version set); gone when it is not there to put
// back. The zero value: no Undo.
type themeUndo struct {
	id, version string
	gone        bool
}

// themeUndoOf is the card's Undo: what the slot showed immediately before this save,
// when the save changed what it shows. A slot on another theme goes back to it; a slot
// already on this theme goes back to the colours the save replaced (the version the
// store kept); a save that changed no colour has none.
func themeUndoOf(applied bool, before string, was theme.File, existed bool, saved usertheme.Saved, set theme.Set) themeUndo {
	switch {
	case !applied || before == "":
		return themeUndo{}
	case before != saved.File.ID:
		return themeUndo{id: before, gone: !set.Valid(before, saved.File.Scheme)}
	case existed && !theme.SameColours(was, saved.File):
		return themeUndo{id: before, version: saved.PreviousVersion, gone: saved.PreviousVersion == ""}
	}
	return themeUndo{}
}

// themeSet returns a func reading the themes' set at each call: only the curated
// catalog when themes is nil.
func themeSet(themes ThemeBackend) func() theme.Set {
	return func() theme.Set {
		if themes == nil {
			return theme.Set{}
		}
		return themes.Snapshot().Set()
	}
}

// userThemeIDs returns a func listing the user's theme ids at each call: none when
// themes is nil.
func userThemeIDs(themes ThemeBackend) func() []string {
	return func() []string {
		if themes == nil {
			return nil
		}
		snap := themes.Snapshot()
		ids := make([]string, len(snap.Themes))
		for i, f := range snap.Themes {
			ids[i] = f.ID
		}
		return ids
	}
}

// userThemeMiss explains a value that is not one of the user's themes: a curated id to
// copy first, else an unknown one.
func userThemeMiss(set func() theme.Set) func(string) error {
	return func(v string) error {
		if t, ok := set().ByID(v); ok && !t.User {
			return fmt.Errorf("%s (%q) is a curated theme; theme open %s copies it to edit", t.Name, v, v)
		}
		return fmt.Errorf("no theme %q among yours (theme list marks them)", v)
	}
}

// themeShowing is the scheme the app shows: appearance.theme, or for system what the
// window published ("" while unknown).
func themeShowing(d ThemeDeps, vals map[string]string) string {
	if s := vals[keyThemeScheme]; s == theme.SchemeDark || s == theme.SchemeLight {
		return s
	}
	if d.Showing != nil {
		if s, ok := d.Showing(); ok {
			return s
		}
	}
	return ""
}

// themeSchemeNote is what follows a slot set for a scheme the app does not show now: it
// changes nothing on screen until the scheme is that one, and the command that switches
// it. "" when it shows.
func themeSchemeNote(pref, showing, scheme string) string {
	switch {
	case showing == scheme:
		return ""
	case pref == "system" && showing == "":
		return fmt.Sprintf("; the scheme is system (the Mac's appearance decides), so it shows while the Mac is %s", scheme)
	case pref == "system":
		return fmt.Sprintf("; the scheme is system, currently %s, so nothing changes on screen until the Mac is %s (settings set appearance.theme %s switches the app)", showing, scheme, scheme)
	}
	return fmt.Sprintf("; the scheme is %s, so nothing changes on screen until it is %s (settings set appearance.theme %s switches it)", pref, scheme, scheme)
}

// optional is a without Required.
func optional(a ArgSpec) ArgSpec {
	a.Required = false
	return a
}

func withDescription(a ArgSpec, d string) ArgSpec {
	a.Description = d
	return a
}

// themeAfterDelete is what a slot naming f shows once f is deleted: the theme it was
// copied from (or that one's), else the scheme's default.
func themeAfterDelete(s theme.Set, f theme.File) theme.Theme {
	after := s.Without(f.ID)
	id := after.Fallback(f.ID, f.Scheme)
	if id == "" {
		id = theme.Default(f.Scheme)
	}
	t, _ := after.ByID(id)
	return t
}

// themeInput is theme.save's file: --file's contents or --data's text, exactly one of
// them, and the arg it came from.
func themeInput(a Args) ([]byte, string, error) {
	path, text := a.String("file"), a.String("data")
	switch {
	case path != "" && text != "":
		return nil, "", InvalidArg("data", "give --file or --data, not both")
	case path == "" && text == "":
		return nil, "", InvalidArg("file", "give the theme file: --file <path>, or --data - to read it from stdin")
	case text != "":
		return []byte(text), "data", nil
	}
	fi, err := os.Stat(path)
	switch {
	case err != nil:
		return nil, "", InvalidArg("file", "%v", err)
	case !fi.Mode().IsRegular():
		return nil, "", InvalidArg("file", "%s is not a file", path)
	case fi.Size() > theme.MaxFileBytes:
		return nil, "", InvalidArg("file", "%s is more than %d KiB", path, theme.MaxFileBytes>>10)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, "", InvalidArg("file", "%v", err)
	}
	return data, "file", nil
}

// themeContrastAt is where the contrast lines go among themeSaved's: after the pinned count.
const themeContrastAt = 3

// themeSaved is a written theme's JSON and its lines: what it is, where it came from,
// how many slots it pins, and where it was written. The caller inserts the contrast check
// at themeContrastAt.
func themeSaved(s usertheme.Saved, set theme.Set) []string {
	f := s.File
	verb := "saved"
	if s.Replaced {
		verb = "replaced"
	}
	from := "from: nothing (made from scratch)"
	if f.From != "" {
		from = "from: " + themeName(set, f.From)
	}
	pinned := fmt.Sprintf("pinned: %d slots", f.Pinned())
	if f.Pinned() == 1 {
		pinned = "pinned: 1 slot"
	}
	lines := []string{fmt.Sprintf("%s %s (%s), a %s theme", verb, f.Name, f.ID, f.Scheme), from, pinned, "written to: " + s.Path + " (change it with theme save, not in place: an edit there adds no card)"}
	return lines
}

// themeName is "Name (id)", or the id alone for a theme the set does not have.
func themeName(s theme.Set, id string) string {
	if t, ok := s.ByID(id); ok {
		return fmt.Sprintf("%s (%s)", t.Name, id)
	}
	return id + " (not a theme now)"
}

// themeList is theme.list's text: the scheme, then each scheme's themes, the user's
// first (marked, with the theme each came from), then the files that did not load.
func themeList(vals map[string]string, showing string, set theme.Set, themes ThemeBackend) string {
	scheme := vals[keyThemeScheme]
	slot := map[string]string{theme.SchemeDark: vals[keyThemeDark], theme.SchemeLight: vals[keyThemeLight]}
	var sb strings.Builder
	fmt.Fprintf(&sb, "scheme: %s (%s)", scheme, keyThemeScheme)
	if scheme == "system" && showing != "" {
		fmt.Fprintf(&sb, ", currently %s", showing)
	}
	sb.WriteString("\n")
	for _, scheme := range []string{theme.SchemeDark, theme.SchemeLight} {
		fmt.Fprintf(&sb, "\n%s themes (%s):\n", scheme, themeSlotKey[scheme])
		ts := set.For(scheme)
		w := 0
		for _, t := range ts {
			w = max(w, len(t.ID))
		}
		for _, t := range ts {
			sel := t.ID == slot[scheme]
			mark := " "
			if sel {
				mark = "*"
			}
			line := fmt.Sprintf("%s %-*s  %s", mark, w, t.ID, t.Name)
			if t.User {
				tag := "yours"
				if t.From != "" {
					tag += ", from " + t.From
				}
				if t.CreatedBy != "" {
					tag += ", by thread " + t.CreatedBy
				}
				line += "  [" + tag + "]"
			}
			sb.WriteString(line + "\n")
		}
	}
	if themes != nil {
		// Not "your themes are files in …": a thread read that as leave to edit them in
		// place, which adds no card and keeps no Undo (theme-fuzz-daemon, model 2).
		sb.WriteString("\nchange one of yours with theme open <id> (the app's editor), or save a new version with theme save " +
			"(theme list <id> prints the file to start from)\n")
		if issues := themes.Snapshot().Issues; len(issues) > 0 {
			fmt.Fprintf(&sb, "not loaded (fix the file in %s, or remove it with theme delete --file <name>):\n", themes.Dir())
			for _, is := range issues {
				fmt.Fprintf(&sb, "  %s: %s\n", is.File, is.Message)
			}
		}
	}
	return strings.TrimRight(sb.String(), "\n")
}
