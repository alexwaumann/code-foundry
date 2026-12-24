package theme

import (
	"encoding/json"
	"errors"
	"maps"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// validJSON is a user theme copied from GitHub Dark with one pinned slot.
func validJSON(t *testing.T, edit func(m map[string]any)) []byte {
	t.Helper()
	f, ok := Curated("github-dark")
	if !ok {
		t.Fatal("no github-dark in the catalog")
	}
	f.ID, f.Name, f.Pair, f.From = "ocean-dusk", "Ocean Dusk", "", "github-dark"
	f.Overrides = map[string]string{"--cf-accent": "#5FB3B3"}
	var m map[string]any
	if err := json.Unmarshal(f.Marshal(), &m); err != nil {
		t.Fatal(err)
	}
	if edit != nil {
		edit(m)
	}
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func base(m map[string]any) map[string]any     { return m["base"].(map[string]any) }
func terminal(m map[string]any) map[string]any { return base(m)["terminal"].(map[string]any) }

func TestParseFile(t *testing.T) {
	tests := []struct {
		name string
		edit func(m map[string]any)
		raw  string // used instead of validJSON when set
		want string // substring of the error; "" = valid
	}{
		{name: "valid"},
		{name: "upper-case hex is normalised", edit: func(m map[string]any) { base(m)["accent"] = " #ABCDEF " }},
		{name: "a createdBy", edit: func(m map[string]any) { m["createdBy"] = "s-5f963f4547cc" }},
		{name: "its name from before 1.0", edit: func(m map[string]any) { m["created_by"] = "s-5f963f4547cc" }},
		{name: "no source", edit: func(m map[string]any) { delete(m, "source") }},
		{name: "not JSON", raw: "{", want: "not JSON"},
		{name: "an array", raw: "[]", want: "want a JSON object, got an array"},
		{name: "a byte order mark", raw: "\xef\xbb\xbf" + string(validJSON(t, nil))},
		{name: "ids are trimmed", edit: func(m map[string]any) { m["id"], m["from"] = "ocean-dusk ", " github-dark" }},
		{name: "a zero-width name", edit: func(m map[string]any) { m["name"] = "\u200b\u200b" }, want: "no control or format characters"},
		{name: "a direction override", edit: func(m map[string]any) { m["name"] = "Ocean \u202eksud" }, want: "no control or format characters"},
		{name: "empty", raw: "", want: "empty file"},
		{name: "two values", raw: string(validJSON(t, nil)) + "{}", want: "more than one JSON value"},
		{name: "unknown field", edit: func(m map[string]any) { m["description"] = "x" }, want: `unknown field "description"`},
		{name: "unknown base field", edit: func(m map[string]any) { base(m)["acent"] = "#000000" }, want: `unknown field "acent"`},
		{name: "no id", edit: func(m map[string]any) { delete(m, "id") }, want: "no id"},
		{name: "bad id", edit: func(m map[string]any) { m["id"] = "Ocean_Dusk" }, want: `id "Ocean_Dusk": use lowercase`},
		{name: "no name", edit: func(m map[string]any) { m["name"] = "  " }, want: "no name"},
		{name: "long name", edit: func(m map[string]any) { m["name"] = strings.Repeat("a", 81) }, want: "at most 80"},
		{name: "bad scheme", edit: func(m map[string]any) { m["scheme"] = "sepia" }, want: `scheme "sepia": must be dark or light`},
		{name: "bad from", edit: func(m map[string]any) { m["from"] = "Github Dark" }, want: "from \"Github Dark\" is not a theme id"},
		{name: "from itself", edit: func(m map[string]any) { m["from"] = "ocean-dusk" }, want: "cannot be copied from itself"},
		{name: "bad createdBy", edit: func(m map[string]any) { m["createdBy"] = "a b" }, want: `createdBy "a b" is not a thread id`},
		{name: "bad createdBy under its old name", edit: func(m map[string]any) { m["created_by"] = "a b" }, want: "not a thread id"},
		{name: "missing base colour", edit: func(m map[string]any) { delete(base(m), "warning") }, want: "base.warning: missing"},
		{name: "short base colour", edit: func(m map[string]any) { base(m)["accent"] = "#12" }, want: `base.accent: "#12" is not #rrggbb`},
		{name: "alpha in base", edit: func(m map[string]any) { base(m)["surface"] = "#11223344" }, want: "base.surface"},
		{name: "bad optional colour", edit: func(m map[string]any) { terminal(m)["cursor"] = "red" }, want: "base.terminal.cursor"},
		{name: "15 ansi", edit: func(m map[string]any) { a := terminal(m)["ansi"].([]any); terminal(m)["ansi"] = a[:15] }, want: "want 16 colors, got 15"},
		{name: "bad ansi", edit: func(m map[string]any) { terminal(m)["ansi"].([]any)[3] = "#zzzzzz" }, want: "ansi[3]"},
		{name: "ansi of numbers", edit: func(m map[string]any) { terminal(m)["ansi"] = []int{1} }, want: "base.terminal.ansi: want a string"},
		{name: "override not a slot name", edit: func(m map[string]any) { m["overrides"] = map[string]any{"--card": "#000000"} }, want: `"--card" is not a slot name`},
		{name: "override bad value", edit: func(m map[string]any) { m["overrides"] = map[string]any{"--cf-accent": "blue"} }, want: `"blue" is not #rrggbb or #rrggbbaa`},
		{name: "override with alpha", edit: func(m map[string]any) { m["overrides"] = map[string]any{"--cf-selection": "#11223344"} }},
		{name: "override of an unknown slot", edit: func(m map[string]any) { m["overrides"] = map[string]any{"--cf-not-a-slot-yet": "#112233"} }, want: `"--cf-not-a-slot-yet" is not a slot`},
		{name: "override of a retired slot", edit: func(m map[string]any) { m["overrides"] = map[string]any{"--cf-icon": "#112233"} }, want: `"--cf-icon" was removed from the app; icons take`},
		{name: "override of a status text slot", edit: func(m map[string]any) {
			m["overrides"] = map[string]any{"--cf-warning-text": "#d29922", "--cf-update-text": "#58a6ff"}
		}},
		{name: "override of a terminal slot", edit: func(m map[string]any) {
			m["overrides"] = map[string]any{"--terminal-ansi-15": "#ffffff", "--sh-flag": "#79c0ff"}
		}},
		{name: "dark scheme on a light surface", edit: func(m map[string]any) { base(m)["surface"] = "#f5ecd9" },
			want: `scheme is "dark" but base.surface #f5ecd9 has OKLab lightness 0.95, a light surface (dark needs at most 0.45): set "scheme": "light", or give a dark surface`},
		{name: "dark scheme on a mid grey", edit: func(m map[string]any) { base(m)["surface"] = "#808080" }, want: "too light for a dark scheme (at most 0.45) and too dark for a light one (at least 0.7)"},
		{name: "light scheme on a dark surface", edit: func(m map[string]any) { m["scheme"] = "light" }, want: `scheme is "light" but base.surface #0d1117`},
		{name: "too big", raw: `{"id":"x","pad":"` + strings.Repeat("x", MaxFileBytes) + `"}`, want: "more than 64 KiB"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			data := []byte(tt.raw)
			if tt.raw == "" && tt.want != "empty file" {
				data = validJSON(t, tt.edit)
			}
			f, err := ParseFile(data)
			if tt.want != "" {
				if !errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), tt.want) {
					t.Fatalf("err = %v, want %q", err, tt.want)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if f.Base.Accent != strings.ToLower(strings.TrimSpace(f.Base.Accent)) || f.Overrides != nil && f.Overrides["--cf-accent"] == "#5FB3B3" {
				t.Errorf("not normalised: %+v", f)
			}
			// What Marshal writes reads back the same.
			again, err := ParseFile(f.Marshal())
			if err != nil || string(again.Marshal()) != string(f.Marshal()) {
				t.Errorf("round trip: %v\n%s\n%s", err, f.Marshal(), again.Marshal())
			}
		})
	}
}

func TestCuratedFilesValidate(t *testing.T) {
	for _, th := range Themes() {
		f, ok := Curated(th.ID)
		if !ok {
			t.Fatalf("%s: no file", th.ID)
		}
		if err := f.Validate(); err != nil {
			t.Errorf("%s: %v", th.ID, err)
		}
		if f.Name != th.Name || f.Scheme != th.Scheme || f.Pair != th.Pair || f.From != "" || f.Source == "" {
			t.Errorf("%s: file %+v does not match its entry %+v", th.ID, f.Theme(), th)
		}
		if !IsCurated(th.ID) {
			t.Errorf("IsCurated(%s) = false", th.ID)
		}
	}
	// A copy is a copy.
	a, _ := Curated("catppuccin-latte")
	a.Base.Terminal.ANSI[0] = "#000000"
	a.Overrides["--syn-kw"] = "#000000"
	if b, _ := Curated("catppuccin-latte"); b.Base.Terminal.ANSI[0] == "#000000" || b.Overrides["--syn-kw"] == "#000000" {
		t.Error("Curated shares its slices or maps")
	}
	if _, ok := Curated("sepia"); ok || IsCurated("sepia") {
		t.Error("sepia is curated?")
	}
}

func TestReadHeader(t *testing.T) {
	tests := []struct {
		data string
		want Header
		ok   bool
	}{
		{`{"id":"a","scheme":"dark","from":"nord","base":7}`, Header{ID: "a", Scheme: "dark", From: "nord"}, true},
		{`{"id":3,"from":"nord"}`, Header{From: "nord"}, true},
		{`{"id":"a",`, Header{}, false},
		{`[]`, Header{}, false},
	}
	for _, tt := range tests {
		got, ok := ReadHeader([]byte(tt.data))
		if got != tt.want || ok != tt.ok {
			t.Errorf("ReadHeader(%s) = %+v, %v; want %+v, %v", tt.data, got, ok, tt.want, tt.ok)
		}
	}
}

// TestParseStored: a file an older release accepted still loads (theme-fuzz-daemon,
// files 3): pins that are not slots are dropped and a scheme the surface contradicts is
// the surface's, each with a note; ParseFile refuses all of them.
func TestParseStored(t *testing.T) {
	pins := func(o map[string]any) func(m map[string]any) { return func(m map[string]any) { m["overrides"] = o } }
	tests := []struct {
		name      string
		edit      func(m map[string]any)
		wantErr   string
		scheme    string
		overrides map[string]string
		notes     []string
	}{
		{name: "retired slots", edit: pins(map[string]any{"--cf-icon": "#112233", "--cf-sidebar-row-active": "#223344", "--cf-accent": "#5fb3b3"}),
			scheme: "dark", overrides: map[string]string{"--cf-accent": "#5fb3b3"},
			notes: []string{"dropped the pin --cf-icon: the app no longer has that slot", "dropped the pin --cf-sidebar-row-active: the app no longer has that slot"}},
		{name: "only retired: no overrides left", edit: pins(map[string]any{"--cf-icon": "#112233"}), scheme: "dark",
			notes: []string{"dropped the pin --cf-icon: the app no longer has that slot"}},
		{name: "not slots", edit: pins(map[string]any{"--cf-primary": "#112233", "--cf-txet": "#112233", "--card": "#112233", "--cf-text": "#eeeeee"}),
			scheme: "dark", overrides: map[string]string{"--cf-text": "#eeeeee"},
			notes: []string{"dropped the pin --card: not a slot",
				"ignored the pin --cf-primary: this version has no such slot (it stays in the file)",
				"ignored the pin --cf-txet: this version has no such slot (it stays in the file)"}},
		{name: "light surface on a dark theme", edit: func(m map[string]any) { base(m)["surface"] = "#f5ecd9" }, scheme: "light",
			overrides: map[string]string{"--cf-accent": "#5fb3b3"}, notes: []string{"read as a light theme: its surface #f5ecd9 is light"}},
		{name: "dark surface on a light theme", edit: func(m map[string]any) { m["scheme"] = "light" }, scheme: "dark",
			overrides: map[string]string{"--cf-accent": "#5fb3b3"}, notes: []string{"read as a dark theme: its surface #0d1117 is dark"}},
		{name: "a mid grey is still refused", edit: func(m map[string]any) { base(m)["surface"] = "#888888" }, wantErr: "too light for a dark scheme"},
		{name: "a bad pin value is still refused", edit: pins(map[string]any{"--cf-text": "red"}), wantErr: "is not #rrggbb"},
		{name: "keys of a later release", edit: func(m map[string]any) {
			m["mood"], base(m)["glow"], terminal(m)["bold"] = "calm", map[string]any{"a": 1}, "#ffffff"
		}, scheme: "dark", overrides: map[string]string{"--cf-accent": "#5fb3b3"}, notes: []string{
			`ignored the key "mood": this version does not know it (it stays in the file)`,
			`ignored the key "base.glow": this version does not know it (it stays in the file)`,
			`ignored the key "base.terminal.bold": this version does not know it (it stays in the file)`}},
		{name: "nothing to forgive", scheme: "dark", overrides: map[string]string{"--cf-accent": "#5fb3b3"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			data := validJSON(t, tt.edit)
			f, notes, err := ParseStored(data)
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("err = %v, want %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if f.Scheme != tt.scheme || !maps.Equal(f.Overrides, tt.overrides) || (tt.overrides == nil) != (f.Overrides == nil) || !slices.Equal(notes, tt.notes) {
				t.Errorf("scheme %q overrides %v notes %q", f.Scheme, f.Overrides, notes)
			}
			if _, err := ParseFile(data); (err == nil) != (len(tt.notes) == 0) {
				t.Errorf("ParseFile err = %v, notes %q", err, tt.notes)
			}
		})
	}
}

// TestCreatedByNames: createdBy is written, and its name from before 1.0 is read, by the
// strict reading, by the stored one and out of a transcript's theme card.
func TestCreatedByNames(t *testing.T) {
	strict := func(b []byte) (File, error) { return ParseFile(b) }
	stored := func(b []byte) (File, error) { f, _, err := ParseStored(b); return f, err }
	card := func(b []byte) (File, error) { var f File; err := json.Unmarshal(b, &f); return f, err }
	for name, keys := range map[string]map[string]string{
		"new": {"createdBy": "s-1"}, "old": {"created_by": "s-1"}, "both": {"createdBy": "s-1", "created_by": "s-2"},
	} {
		for how, read := range map[string]func([]byte) (File, error){"strict": strict, "stored": stored, "card": card} {
			f, err := read(validJSON(t, func(m map[string]any) {
				for k, v := range keys {
					m[k] = v
				}
			}))
			if err != nil || f.CreatedBy != "s-1" {
				t.Errorf("%s, %s: createdBy %q, %v", name, how, f.CreatedBy, err)
			}
			if out := string(f.MarshalStored()); !strings.Contains(out, `"createdBy": "s-1"`) || strings.Contains(out, "created_by") {
				t.Errorf("%s, %s: written as\n%s", name, how, out)
			}
		}
	}
}

// TestVersionIsForGood: these were computed before created_by became createdBy. History
// files and the theme cards in transcripts name versions, so they never change.
func TestVersionIsForGood(t *testing.T) {
	f, _ := Curated("github-dark")
	f.ID, f.Name, f.From, f.CreatedBy = "ocean", "Ocean", "github-dark", "s-1"
	if v := f.Version(); v != "32584f25fc7618982f9db2c4020b8fb6" {
		t.Errorf("version with a thread = %s", v)
	}
	f.CreatedBy = ""
	if v := f.Version(); v != "4674b3963fceda31d7c23ee9af3dac6b" {
		t.Errorf("version without one = %s", v)
	}
}

// TestUnknownKeysAreKept: what a later release wrote into a stored file is written again,
// where it was, and changes neither the version nor what theme.list <theme> prints.
func TestUnknownKeysAreKept(t *testing.T) {
	data := validJSON(t, func(m map[string]any) {
		m["mood"], base(m)["glow"], terminal(m)["bold"] = "calm <b>", map[string]any{"a": []any{1.0, nil}}, "#FFFFFF"
		m["overrides"].(map[string]any)["--cf-aurora"] = "#112233"
	})
	f, _, err := ParseStored(data)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := ParseFile(f.Marshal())
	if err != nil || plain.Version() != f.Version() {
		t.Errorf("theme.list's form is not the plain theme: %v", err)
	}
	if got := string(plain.MarshalStored()); got != string(plain.Marshal()) {
		t.Errorf("a plain theme is stored as\n%s", got)
	}
	plain.Name = "Renamed"
	saved := plain.WithUnknownOf(File{}, f)
	var m, was map[string]any
	if err := errors.Join(json.Unmarshal(saved.MarshalStored(), &m), json.Unmarshal(data, &was)); err != nil {
		t.Fatal(err)
	}
	if want, got := was["overrides"].(map[string]any), m["overrides"].(map[string]any); m["mood"] != "calm <b>" || terminal(m)["bold"] != "#FFFFFF" ||
		!reflect.DeepEqual(base(m)["glow"], base(was)["glow"]) || got["--cf-aurora"] != want["--cf-aurora"] || got["--cf-accent"] != "#5fb3b3" || m["name"] != "Renamed" {
		t.Errorf("stored as\n%s", saved.MarshalStored())
	}
	again, notes, err := ParseStored(saved.MarshalStored())
	if err != nil || len(notes) != 4 || string(again.MarshalStored()) != string(saved.MarshalStored()) {
		t.Errorf("read again: %v, notes %q", err, notes)
	}
}

// TestUnknownKeysNeverMakeAFileTooLarge: the file must read again after the save.
func TestUnknownKeysNeverMakeAFileTooLarge(t *testing.T) {
	data := validJSON(t, func(m map[string]any) { m["mood"], m["source"] = strings.Repeat("x", 62<<10), "" })
	f, _, err := ParseStored(data)
	if err != nil {
		t.Fatal(err)
	}
	next := f
	next.Source = strings.Repeat("\u2028", maxSourceLen) // six bytes each once written
	if got := next.WithUnknownOf(f).MarshalStored(); len(got) > MaxFileBytes || strings.Contains(string(got), "mood") {
		t.Errorf("%d bytes", len(got))
	}
}
