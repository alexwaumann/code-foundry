package pluginsdk

import (
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

func validManifest() Manifest {
	return Manifest{
		Name: "hello", Version: "0.1.0", Protocol: ProtocolVersion, Exec: []string{"bin/hello"},
		Commands: []CommandSpec{
			{Name: "greet", Title: "Greet", Args: []ArgSpec{{Name: "name", Positional: true}}},
			{Name: "send", Title: "Send", Confirm: "Send {text}?", Args: []ArgSpec{
				{Name: "text", Required: true},
				{Name: "thread", Context: ArgContextThread},
			}},
		},
		Surfaces: []SurfaceSpec{{ID: "main", Title: "Hello", Entry: "ui/index.html", Icon: "hand", Scope: ScopeThread}},
	}
}

func TestManifestValidate(t *testing.T) {
	tests := []struct {
		name   string
		mutate func(*Manifest)
		want   string // substring of the error; "" means valid
	}{
		{name: "valid", mutate: func(*Manifest) {}},
		{name: "name uppercase", mutate: func(m *Manifest) { m.Name = "Hello" }, want: "name: "},
		{name: "name too long", mutate: func(m *Manifest) { m.Name = strings.Repeat("a", 65) }, want: "name: "},
		{name: "name reserved", mutate: func(m *Manifest) { m.Name = "logs" }, want: "reserved"},
		{name: "version with v", mutate: func(m *Manifest) { m.Version = "v1.0.0" }, want: "version"},
		{name: "version prerelease", mutate: func(m *Manifest) { m.Version = "1.0.0-rc.1+build.5" }},
		{name: "version two parts", mutate: func(m *Manifest) { m.Version = "1.0" }, want: "version"},
		{name: "version leading zero", mutate: func(m *Manifest) { m.Version = "01.0.0" }, want: "version"},
		{name: "minHostVersion", mutate: func(m *Manifest) { m.MinHostVersion = "0.31.0" }},
		{name: "minHostVersion prerelease", mutate: func(m *Manifest) { m.MinHostVersion = "0.31.0-rc.1" }},
		{name: "minHostVersion with v", mutate: func(m *Manifest) { m.MinHostVersion = "v0.31.0" }, want: "minHostVersion"},
		{name: "minHostVersion two parts", mutate: func(m *Manifest) { m.MinHostVersion = "0.31" }, want: "minHostVersion"},
		{name: "protocol missing", mutate: func(m *Manifest) { m.Protocol = 0 }, want: "protocol: must be 2"},
		{name: "protocol older", mutate: func(m *Manifest) { m.Protocol = 1 }, want: "protocol: must be 2"},
		{name: "protocol newer", mutate: func(m *Manifest) { m.Protocol = 3 }, want: "protocol: must be 2"},
		{name: "exec missing", mutate: func(m *Manifest) { m.Exec = nil }, want: "exec"},
		{name: "exec on PATH", mutate: func(m *Manifest) { m.Exec = []string{"python3", "main.py"} }},
		{name: "exec absolute", mutate: func(m *Manifest) { m.Exec = []string{"/bin/sh"} }, want: "relative"},
		{name: "exec escapes", mutate: func(m *Manifest) { m.Exec = []string{"../other/bin"} }, want: "leaves"},
		{name: "exec escapes after clean", mutate: func(m *Manifest) { m.Exec = []string{"bin/../../x"} }, want: "leaves"},
		{name: "command name bad", mutate: func(m *Manifest) { m.Commands[0].Name = "Greet" }, want: "commands[0].name"},
		{name: "command dotted", mutate: func(m *Manifest) { m.Commands[0].Name = "run.rerun-failed" }},
		{name: "command show reserved", mutate: func(m *Manifest) { m.Commands[0].Name = "show.main" }, want: "reserved for surfaces"},
		{name: "command duplicate", mutate: func(m *Manifest) { m.Commands[1].Name = "greet" }, want: "declared twice"},
		{name: "command title missing", mutate: func(m *Manifest) { m.Commands[0].Title = "" }, want: "commands[0].title"},
		{name: "command rows", mutate: func(m *Manifest) {
			m.Commands[0].Rows = []CommandRow{{Args: map[string]string{"name": "Ada"}, Title: "Greet Ada"}, {Args: map[string]string{"name": "Bo"}, Title: "Greet Bo", Description: "Hi."}}
		}},
		{name: "command row without title", mutate: func(m *Manifest) {
			m.Commands[0].Rows = []CommandRow{{Args: map[string]string{"name": "Ada"}}}
		}, want: "commands[0].rows[0].title"},
		{name: "command row without args", mutate: func(m *Manifest) { m.Commands[0].Rows = []CommandRow{{Title: "Greet"}} }, want: "commands[0].rows[0].args"},
		{name: "command row with an unknown arg", mutate: func(m *Manifest) {
			m.Commands[0].Rows = []CommandRow{{Args: map[string]string{"who": "Ada"}, Title: "Greet Ada"}}
		}, want: "who"},
		{name: "command row twice", mutate: func(m *Manifest) {
			m.Commands[0].Rows = []CommandRow{{Args: map[string]string{"name": "Ada"}, Title: "Greet Ada"}, {Args: map[string]string{"name": "Ada"}, Title: "Again"}}
		}, want: "commands[0].rows[1]"},
		{name: "command timeout too long", mutate: func(m *Manifest) { m.Commands[0].TimeoutSeconds = 601 }, want: "timeoutSeconds"},
		{name: "arg reserved", mutate: func(m *Manifest) { m.Commands[0].Args[0].Name = "json" }, want: "reserved"},
		{name: "arg type unknown", mutate: func(m *Manifest) { m.Commands[0].Args[0].Type = "float" }, want: "unknown type"},
		{name: "arg enum without values", mutate: func(m *Manifest) { m.Commands[0].Args[0].Type = ArgEnum }, want: "needs values"},
		{name: "arg enum default not a value", mutate: func(m *Manifest) {
			m.Commands[0].Args[0] = ArgSpec{Name: "x", Type: ArgEnum, Enum: []string{"a"}, Default: "b"}
		}, want: "not one of"},
		{name: "arg required with default", mutate: func(m *Manifest) { m.Commands[0].Args[0].Required = true; m.Commands[0].Args[0].Default = "x" }, want: "required arg"},
		{name: "arg context on bool", mutate: func(m *Manifest) {
			m.Commands[0].Args[0] = ArgSpec{Name: "x", Type: ArgBool, Context: ArgContextThread}
		}, want: "string or a path"},
		{name: "arg context unknown", mutate: func(m *Manifest) { m.Commands[0].Args[0].Context = "session" }, want: "unknown context"},
		{name: "arg duplicate", mutate: func(m *Manifest) { m.Commands[1].Args[1].Name = "text" }, want: "declared twice"},
		{name: "menus thread", mutate: func(m *Manifest) { m.Commands[1].Menus = []pageapi.PluginMenu{MenuThread} }},
		{name: "menus pull request", mutate: func(m *Manifest) {
			m.Commands[1].Args = append(m.Commands[1].Args, ArgSpec{Name: "pr", Context: ArgContextPR})
			m.Commands[1].Menus = []pageapi.PluginMenu{MenuThread, MenuPR}
		}},
		{name: "menus unknown", mutate: func(m *Manifest) { m.Commands[1].Menus = []pageapi.PluginMenu{"tab"} }, want: `unknown menu "tab"`},
		{name: "menus twice", mutate: func(m *Manifest) { m.Commands[1].Menus = []pageapi.PluginMenu{MenuThread, MenuThread} }, want: "listed twice"},
		{name: "menus thread without a thread arg", mutate: func(m *Manifest) { m.Commands[0].Menus = []pageapi.PluginMenu{MenuThread} },
			want: `commands[0].menus: "thread" needs an arg with context "thread"`},
		{name: "menus pull request without a pr arg", mutate: func(m *Manifest) { m.Commands[1].Menus = []pageapi.PluginMenu{MenuPR} },
			want: `"pr" needs an arg with context "pr"`},
		{name: "arg context pr", mutate: func(m *Manifest) { m.Commands[0].Args[0].Context = ArgContextPR }},
		{name: "arg context pr on a path", mutate: func(m *Manifest) {
			m.Commands[0].Args[0] = ArgSpec{Name: "x", Type: ArgPath, Context: ArgContextPR}
		}, want: "a pr arg is a string"},
		{name: "arg named context-pr", mutate: func(m *Manifest) { m.Commands[0].Args[0].Name = "context-pr" }, want: "reserved"},
		{name: "arg named context-anything", mutate: func(m *Manifest) { m.Commands[0].Args[0].Name = "context-page" }, want: "reserved"},
		{name: "arg named as a common flag", mutate: func(m *Manifest) { m.Commands[0].Args[0].Name = "timeout" }, want: "reserved"},
		{name: "plugin named menu", mutate: func(m *Manifest) { m.Name = "menu" }, want: "reserved"},
		{name: "plugin named as a fact root", mutate: func(m *Manifest) { m.Name = "thread" }, want: "reserved"},
		{name: "plugin named as a likely fact root", mutate: func(m *Manifest) { m.Name = "terminal" }, want: "reserved"},
		{name: "plugin name starts with a digit", mutate: func(m *Manifest) { m.Name = "2fa" }, want: hostkit.NameRule},
		{name: "plugin name with two hyphens", mutate: func(m *Manifest) { m.Name = "a--b" }, want: hostkit.NameRule},
		{name: "plugin name ends with a hyphen", mutate: func(m *Manifest) { m.Name = "a-" }, want: hostkit.NameRule},
		{name: "command name starts with a digit", mutate: func(m *Manifest) { m.Commands[0].Name = "greet.2" }, want: hostkit.NameRule},
		{name: "confirm unknown placeholder", mutate: func(m *Manifest) { m.Commands[1].Confirm = "Drop {what}?" }, want: "unknown arg"},
		{name: "surface id bad", mutate: func(m *Manifest) { m.Surfaces[0].ID = "Main" }, want: "surfaces[0].id"},
		{name: "surface scope bad", mutate: func(m *Manifest) { m.Surfaces[0].Scope = "repo" }, want: "unknown scope"},
		{name: "surface scope pr", mutate: func(m *Manifest) { m.Surfaces[0].Scope = ScopePR }},
		{name: "surface scope workspace", mutate: func(m *Manifest) { m.Surfaces[0].Scope = ScopeWorkspace }},
		{name: "surface icon bad", mutate: func(m *Manifest) { m.Surfaces[0].Icon = "Hand" }, want: "lucide"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			m := validManifest()
			tt.mutate(&m)
			err := m.validate()
			switch {
			case tt.want == "" && err != nil:
				t.Fatalf("unexpected error: %v", err)
			case tt.want != "" && err == nil:
				t.Fatalf("no error, want %q", tt.want)
			case tt.want != "" && !strings.Contains(err.Error(), tt.want):
				t.Fatalf("error %q does not contain %q", err, tt.want)
			}
		})
	}
}

func TestParseManifestWarnsUnknownFields(t *testing.T) {
	data := `{"name":"hello","version":"0.1.0","protocol":2,"exec":["bin/hello"],"icon":"x",
	  "commands":[{"name":"greet","title":"Greet","keybindings":["cmd+g"],"args":[{"name":"x","hint":"y"}]}]}`
	m, warnings, err := LoadManifest([]byte(data))
	if err != nil {
		t.Fatal(err)
	}
	if m.Name != "hello" || len(m.Commands) != 1 {
		t.Fatalf("manifest %+v", m)
	}
	want := []string{"icon: unknown field",
		"commands[0].keybindings: unknown field", "commands[0].args[0].hint: unknown field"}
	for _, w := range want {
		if !slices.Contains(warnings, w) {
			t.Errorf("missing warning %q in %q", w, warnings)
		}
	}
	if _, _, err := parseManifest([]byte("{")); err == nil {
		t.Error("syntax error not reported")
	}
}

// TestJSONFieldNames keeps the hand-written field lists in step with the struct tags.
func TestJSONFieldNames(t *testing.T) {
	for _, schema := range []any{Manifest{}, CommandSpec{}, CommandRow{}, ArgSpec{}, SurfaceSpec{}, WakeSpec{}, WakeArgSpec{}} {
		var tags []string
		rt := reflect.TypeOf(schema)
		for i := range rt.NumField() {
			name, _, _ := strings.Cut(rt.Field(i).Tag.Get("json"), ",")
			tags = append(tags, name)
		}
		if got := jsonFieldNames(schema); !slices.Equal(got, tags) {
			t.Errorf("%s: jsonFieldNames %q, tags %q", rt.Name(), got, tags)
		}
	}
}

func TestProvidedViews(t *testing.T) {
	mf, warnings, err := LoadManifest([]byte(`{"name":"sample","protocol":2,"version":"1.0.0","surfaces":[{"id":"queue","title":"Queue","scope":"global","entry":"ui/index.html","provides":"prs"}]}`))
	if err != nil || len(warnings) != 0 || mf.Surfaces[0].Provides != hostkit.ViewPRs {
		t.Fatalf("load: %+v %v %v", mf, warnings, err)
	}
	for _, tt := range []struct {
		view  string
		scope pageapi.PluginScope
		when  string
		ok    bool
	}{
		{hostkit.ViewPRs, ScopeGlobal, "", true},
		{hostkit.ViewPR, ScopePR, "", true},
		{hostkit.ViewPRs, ScopeThread, "", false},
		{hostkit.ViewPR, ScopeGlobal, "", false},
		{hostkit.ViewPR, ScopePR, "thread.pr", false},
		{hostkit.ViewFile, ScopeFile, "", true},
		{hostkit.ViewFile, ScopeItem, "", false},
		{hostkit.ViewFile, ScopeFile, "thread", false},
		{hostkit.ViewPRs, ScopeFile, "", false},
		{hostkit.ViewDiff, ScopeWorktree, "", true},
		{hostkit.ViewDiff, ScopeThread, "", false},
		{hostkit.ViewDiff, ScopePR, "", true},
		{hostkit.ViewProjects, ScopeGlobal, "", true},
		{hostkit.ViewProjects, ScopeProject, "", false},
		{"pr-diff", ScopePR, "", false},
		{"", ScopeItem, "", true},
		{"unknown", ScopeGlobal, "", false},
	} {
		mf := Manifest{Name: "reviews", Version: "1.0.0", Protocol: ProtocolVersion,
			Surfaces: []SurfaceSpec{{ID: "queue", Title: "Queue", Entry: "ui/index.html", Provides: tt.view, Scope: tt.scope, When: tt.when}}}
		if err := mf.validate(); (err == nil) != tt.ok || (err != nil && !strings.Contains(err.Error(), ".provides")) {
			t.Errorf("%+v: %v", tt, err)
		}
	}
	// A role that went says what a manifest has now.
	gone := Manifest{Name: "reader", Version: "1.0.0", Protocol: ProtocolVersion, Surfaces: []SurfaceSpec{{ID: "pr-diff", Title: "Diff", Entry: "ui/index.html", Scope: ScopePR, Provides: "pr-diff"}}}
	if err := gone.validate(); err == nil || !strings.Contains(err.Error(), `provide "diff"`) {
		t.Errorf("pr-diff: %v", err)
	}
	// Nothing opens a file surface that the app's File tabs cannot show.
	m := Manifest{Name: "reader", Version: "1.0.0", Protocol: ProtocolVersion, Surfaces: []SurfaceSpec{{ID: "file", Title: "File", Entry: "ui/index.html", Scope: ScopeFile}}}
	if err := m.validate(); err == nil || !strings.Contains(err.Error(), ".scope") {
		t.Fatalf("file surface that provides nothing: %v", err)
	}
}

func TestSurfaceFiles(t *testing.T) {
	mf, warnings, err := LoadManifest([]byte(`{"name":"csv","protocol":2,"version":"1.0.0","surfaces":[{"id":"table","title":"Table","scope":"file","entry":"ui/index.html","provides":"file","files":["*.csv","*.tsv"]}]}`))
	if err != nil || len(warnings) != 0 || !slices.Equal(mf.Surfaces[0].Files, []string{"*.csv", "*.tsv"}) {
		t.Fatalf("load: %+v %v %v", mf, warnings, err)
	}
	many := make([]string, hostkit.MaxFileGlobs+1)
	for i := range many {
		many[i] = fmt.Sprintf("*.x%d", i)
	}
	for _, tt := range []struct {
		name     string
		provides string
		files    []string
		want     string // "" for valid
	}{
		{"none is every file", hostkit.ViewFile, nil, ""},
		{"the most", hostkit.ViewFile, many[:hostkit.MaxFileGlobs], ""},
		{"another role", hostkit.ViewDiff, []string{"*.csv"}, `surfaces[0].files: only a surface with provides "file" says which files it is for`},
		{"empty", hostkit.ViewFile, []string{}, "surfaces[0].files: empty: leave files out for every file"},
		{"too many", hostkit.ViewFile, many, "surfaces[0].files: more than 32"},
		{"a path", hostkit.ViewFile, []string{"*.csv", "docs/*.md"}, `surfaces[0].files[1]: "docs/*.md" is a path`},
		{"twice", hostkit.ViewFile, []string{"*.md", "*.MD"}, `surfaces[0].files[1]: "*.MD" declared twice (case does not count)`},
		{"too many stars", hostkit.ViewFile, []string{"*a*b*c*"}, `surfaces[0].files[0]: "*a*b*c*" has 4 *`},
	} {
		scope := ScopeFile
		if tt.provides == hostkit.ViewDiff {
			scope = ScopeWorktree
		}
		m := Manifest{Name: "csv", Version: "1.0.0", Protocol: ProtocolVersion,
			Surfaces: []SurfaceSpec{{ID: "table", Title: "Table", Entry: "ui/index.html", Scope: scope, Provides: tt.provides, Files: tt.files}}}
		err := m.validate()
		if tt.want == "" && err != nil || tt.want != "" && (err == nil || !strings.Contains(err.Error(), tt.want)) {
			t.Errorf("%s: %v, want %q", tt.name, err, tt.want)
		}
	}
}

func TestSurfaceGallery(t *testing.T) {
	mf, warnings, err := LoadManifest([]byte(`{"name":"viewer","protocol":2,"version":"1.0.0","surfaces":[{"id":"file","title":"File","scope":"file","entry":"ui/index.html","provides":"file","gallery":true}]}`))
	if err != nil || len(warnings) != 0 || !mf.Surfaces[0].Gallery {
		t.Fatalf("load: %+v %v %v", mf, warnings, err)
	}
	m := Manifest{Name: "viewer", Version: "1.0.0", Protocol: ProtocolVersion,
		Surfaces: []SurfaceSpec{{ID: "diff", Title: "Diff", Entry: "ui/index.html", Scope: ScopeWorktree, Provides: hostkit.ViewDiff, Gallery: true}}}
	if err := m.validate(); err == nil || !strings.Contains(err.Error(), `surfaces[0].gallery: only a surface with provides "file" draws the app's Gallery tabs`) {
		t.Fatalf("a diff surface with gallery: %v", err)
	}
}
