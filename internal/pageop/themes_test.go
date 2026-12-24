package pageop_test

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"testing/synctest"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/internal/store/usertheme"
	"github.com/alexwaumann/code-foundry/internal/theme"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ocean is a theme of the user's: one of the app's under another name.
func ocean(t *testing.T) theme.File {
	t.Helper()
	f, ok := theme.Curated("github-dark")
	if !ok {
		t.Fatal("no github-dark")
	}
	f.ID, f.Name, f.Pair, f.From = "ocean", "Ocean", "", "github-dark"
	return f
}

// withThemes are dependencies with the user's themes in a folder of their own.
func withThemes(t *testing.T) (pageop.Deps, *usertheme.Store) {
	t.Helper()
	d := deps()
	store := usertheme.New(usertheme.Options{Dir: t.TempDir(), Bus: d.Bus})
	d.Themes = store
	d.Settings = &fewSettings{bus: d.Bus, values: map[string]string{settings.KeyTheme: "system", settings.KeyThemeDark: "ocean", settings.KeyThemeLight: "github-light"}}
	return d, store
}

// The list has the user's themes and the app's, and the list of one gives the same record.
func TestThemes(t *testing.T) {
	d, store := withThemes(t)
	m := manager(t, d)
	if _, err := store.Save(ocean(t)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(store.Dir(), "bad.json"), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	store.Load()
	list := read[pageapi.Themes](t, m, "theme.list", `{}`)
	if list.Scheme != "system" || list.Dark != "ocean" || list.Light != "github-light" || list.Dir != store.Dir() || len(list.Issues) != 1 || list.Issues[0].File != "bad.json" {
		t.Errorf("list = %+v", list)
	}
	if len(list.Themes) != 1+len(theme.Themes()) {
		t.Fatalf("%d themes, want the user's and the app's %d", len(list.Themes), len(theme.Themes()))
	}
	for _, x := range list.Themes {
		one := read[pageapi.Themes](t, m, "theme.list", `{"theme":"`+x.ID+`"}`)
		if len(one.Themes) != 1 {
			t.Fatalf("%s: %d themes", x.ID, len(one.Themes))
		}
		equal(t, x.ID, one.Themes[0], x)
		if want := x.ID == "ocean" || x.ID == "github-light"; x.Selected != want {
			t.Errorf("%s: selected %t", x.ID, x.Selected)
		}
	}
	mine, f := list.Themes[0], ocean(t)
	if mine.ID != "ocean" || !mine.User || mine.From != "github-dark" || mine.Path != store.Path("ocean") || mine.Base.Canvas != f.Base.Canvas ||
		mine.Base.Terminal.Cursor != f.Base.Terminal.Cursor || len(mine.Base.Terminal.Ansi) != 16 || len(mine.Overrides) != len(f.Overrides) {
		t.Errorf("the user's = %+v", mine)
	}
	for args, want := range map[string]string{`{"theme":"nope"}`: `not-found: no theme "nope"`, `{"theme":"No pe"}`: `invalid: `} {
		if got := told(m.ReadArtifactResource(t.Context(), "theme.list", args)); !strings.HasPrefix(got, want) {
			t.Errorf("%s: %s", args, got)
		}
	}
}

// A window checks a theme some time after it changed. Until it has, its contrast says so, and it
// never gives what was found about an older version.
func TestThemeContrast(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d, store := withThemes(t)
		m := manager(t, d)
		check := following(t, m, "theme.list", `{"theme":"ocean"}`, "themes.contrast.checked", "themes.contrast.issues.slot")
		equal(t, "no such theme", check(), `not-found: no theme "ocean"`)
		f := ocean(t)
		save := func() {
			if _, err := store.Save(f); err != nil {
				t.Fatal(err)
			}
		}
		report := func() {
			if err := d.ThemeReports.Publish(theme.Report{ID: "ocean", Version: f.Version(), Issues: []theme.ContrastIssue{{Slot: "--cf-text", Against: "--cf-canvas", Label: "text", Ratio: 2, Required: 4.5}}}); err != nil {
				t.Fatal(err)
			}
		}
		const found = `{"themes":[{"contrast":{"checked":true,"issues":[{"slot":"--cf-text"}]}}]}`
		save()
		equal(t, "saved", check(), `{"themes":[{"contrast":{"checked":false,"issues":[]}}]}`)
		report()
		equal(t, "checked", check(), found)
		f.Base.Text = "#ffffff"
		save()
		equal(t, "changed", check(), `{"themes":[{"contrast":{"checked":false,"issues":[]}}]}`)
		report()
		equal(t, "checked again", check(), found)
		if got := read[pageapi.Themes](t, m, "theme.list", `{"theme":"nord"}`); len(got.Themes) != 1 || got.Themes[0].Contrast != nil {
			t.Errorf("the app's own has no contrast: %+v", got)
		}
	})
}

// picture is a settings service with one backdrop.
type picture struct {
	pageop.Settings
	data []byte
}

func (p picture) ReadBackdrop(_ context.Context, r *connect.Request[v1.ReadBackdropRequest]) (*connect.Response[v1.ReadBackdropResponse], error) {
	return connect.NewResponse(&v1.ReadBackdropResponse{Data: p.data, MimeType: "image/png"}), nil
}

// A picture that is more than a page may get at once comes in parts, which make it whole.
func TestBackdropInParts(t *testing.T) {
	data := make([]byte, 5<<19) // two and a half parts
	for i := range data {
		data[i] = byte(i >> 12)
	}
	d := deps()
	d.Settings = picture{data: data}
	m := manager(t, d)
	var got []byte
	next, parts := int32(0), 0
	for parts == 0 || next > 0 {
		p := read[pageapi.BackdropPart](t, m, "backdrop.read", `{"name":"a.png","offset":`+strconv.Itoa(int(next))+`}`)
		if p.Size != int32(len(data)) || p.MIME != "image/png" {
			t.Fatalf("part %d of %d bytes, %s", parts, p.Size, p.MIME)
		}
		got, next = append(got, p.Contents...), p.Next
		parts++
	}
	if parts != 3 || string(got) != string(data) {
		t.Errorf("%d parts make %d bytes, want 3 and the same picture", parts, len(got))
	}
	if res := told(m.ReadArtifactResource(t.Context(), "backdrop.read", `{"name":"a.png","offset":9999999}`)); !strings.HasPrefix(res, "invalid: ") {
		t.Errorf("past its end: %s", res)
	}
}
