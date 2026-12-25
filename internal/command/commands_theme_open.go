package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/theme"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ViewThemes is the ShowView name of the Themes page: the theme list for one scheme's
// slot, a gallery that previews the picked theme, and Apply. "themes.dark" and
// "themes.light" open it editing that slot; plain "themes" edits the slot in use.
const ViewThemes = "themes"

// ViewThemeEditPrefix is the ShowView name of the Themes page editing one of the user's
// themes: "themes.edit.<id>". The page opens on the theme's scheme with the editor
// beside the gallery.
const ViewThemeEditPrefix = ViewThemes + ".edit."

// ThemeOpened is theme.open's JSON result.
type ThemeOpened struct {
	Windows    int    `json:"windows" doc:"The app windows that opened the page. 0: nobody saw anything."`
	Theme      string `json:"theme,omitempty" doc:"The theme the editor opened: one of yours, or the copy of a curated one."`
	CopiedFrom string `json:"copiedFrom,omitempty" doc:"The curated theme it is a copy of, when it was copied now."`
}

// RegisterThemeOpen registers theme.open, which opens the GUI's Themes page (emitted as
// UiIntent.ShowView): to pick a theme for a slot, or in the editor on one theme. The page
// previews a theme before it writes appearance.theme_dark or appearance.theme_light through
// theme.set; the editor checks contrast as it goes, and saving is theme.save. A curated theme
// is copied into the user's themes first, and the copy is what the editor opens; --copy
// copies one of the user's own the same way.
func RegisterThemeOpen(r *Registry, e Emitter, themes ThemeBackend) error {
	set := themeSet(themes)
	return r.Register(Command{
		Name:  "theme.open",
		JSON:  reflect.TypeFor[ThemeOpened](),
		Title: "Choose Theme…",
		Description: "Open the Themes page: preview each theme in a gallery of the app's controls, then apply it to the dark or light slot. " +
			"With a theme, open it in the page's editor: change its base colors or pin single slots, with the gallery previewing every change " +
			"and the contrast checked as you go; Save writes the file. A curated theme is copied into your themes first, and the copy is edited.",
		Category: "Settings",
		Args: []ArgSpec{
			{Name: "theme", Type: Enum, Positional: true, Description: "A theme's id: open it in the editor (theme list prints them)",
				EnumFunc: func() []string {
					ts := set().Themes()
					ids := make([]string, len(ts))
					for i, t := range ts {
						ids[i] = t.ID
					}
					return ids
				},
				EnumMiss: func(v string) error { return fmt.Errorf("no theme %q (theme list prints the ids)", v) }},
			{Name: "slot", Type: Enum, Enum: []string{theme.SchemeDark, theme.SchemeLight}, Description: "The slot to pick a theme for (default: the one in use); leave out the theme"},
			// A copy of one of your own: the Themes page's Customize on it.
			{Name: "copy", Type: Bool, Description: "Copy the theme first and open the copy, also one of yours (a curated theme is always copied)"},
		},
		// The palette's Duplicate Theme, where it was: it asks for the theme.
		Rows: []Row{{Args: map[string]string{"copy": "true"}, Title: "Duplicate Theme", Ask: []string{"theme"},
			Description: "Copy a theme into your themes and open the copy in the editor, to change it."}},
		// No default chord; bindable in settings. The GUI presents it locally
		// (gui/frontend/src/keys/bindings.ts), so only that window opens the page.
		Run: func(_ context.Context, uctx Context, a Args) (Result, error) {
			id := a.String("theme")
			if id == "" && a.Bool("copy") {
				return Result{}, InvalidArg("copy", "give the theme to copy")
			}
			if id == "" {
				name := ViewThemes
				if s := a.String("slot"); s != "" {
					name += "." + s
				}
				// Like the view commands: in the app the page opening is the feedback; the
				// CLI says how many windows it went to.
				out := EmitTo(e, &v1.UiIntent{Intent: &v1.UiIntent_ShowView_{ShowView: &v1.UiIntent_ShowView{Name: name}}}).CLIResult(uctx)
				out.JSON = ThemeOpened{Windows: out.JSON.(pageapi.ShownInWindows).Windows}
				return out, nil
			}
			if a.Has("slot") {
				return Result{}, InvalidArg("slot", "give a theme or a slot: a theme opens on its own scheme")
			}
			if themes == nil {
				return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("this daemon has no user themes"))
			}
			f, user, err := themes.Get(id)
			if err != nil {
				return Result{}, themeErr("theme", err)
			}
			copied := ""
			if !user || a.Bool("copy") {
				saved, err := themes.Duplicate(f.ID, "", themeCaller(uctx))
				if err != nil {
					return Result{}, themeErr("theme", err)
				}
				copied, f = f.ID, saved.File
			}
			res := EmitTo(e, &v1.UiIntent{Intent: &v1.UiIntent_ShowView_{ShowView: &v1.UiIntent_ShowView{Name: ViewThemeEditPrefix + f.ID}}})
			msg := ""
			if copied != "" {
				msg = fmt.Sprintf("copied %s to %s (%s); ", copied, f.Name, f.ID)
			}
			js := ThemeOpened{Windows: res.Windows, Theme: f.ID, CopiedFrom: copied}
			if uctx.ActiveView == "" && res.Windows > 0 {
				return Result{Message: fmt.Sprintf("%sediting %s in the Themes page (windows=%d)", msg, f.ID, res.Windows), JSON: js}, nil
			}
			out := res.CLIResult(uctx)
			if msg != "" && out.Message != "" {
				out.Message = msg + out.Message
			}
			out.JSON = js
			return out, nil
		},
	})
}
