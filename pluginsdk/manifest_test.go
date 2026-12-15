package pluginsdk

import (
	"reflect"
	"slices"
	"strings"
	"testing"
)

func validManifest() Manifest {
	return Manifest{
		Name: "hello", Version: "0.1.0", Protocol: 1, Exec: []string{"bin/hello"},
		Commands: []CommandSpec{
			{Name: "greet", Title: "Greet", Args: []ArgSpec{{Name: "name", Positional: true}}},
			{Name: "send", Title: "Send", Confirm: "Send {text}?", Args: []ArgSpec{
				{Name: "text", Required: true},
				{Name: "thread", Context: ArgContextThread},
			}},
		},
		Surfaces: []SurfaceSpec{{ID: "main", Title: "Hello", Icon: "hand", Scope: ScopeThread, Placement: []string{PlacementPanel}}},
	}
}

func TestManifestValidate(t *testing.T) {
	tests := []struct {
		name   string
		mutate func(*Manifest)
		want   string // substring of the error; "" means valid
	}{
		{name: "valid", mutate: func(*Manifest) {}},
		{name: "name with digits first", mutate: func(m *Manifest) { m.Name = "1password"; m.Commands, m.Surfaces = nil, nil }},
		{name: "name with digits first and a surface", mutate: func(m *Manifest) { m.Name = "1password"; m.Commands = nil }, want: "cannot carry commands or surfaces"},
		{name: "name with digits first and commands", mutate: func(m *Manifest) { m.Name = "1password" }, want: "cannot carry commands"},
		{name: "name trailing hyphen without commands", mutate: func(m *Manifest) { m.Name = "x-"; m.Commands, m.Surfaces = nil, nil }},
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
		{name: "protocol missing", mutate: func(m *Manifest) { m.Protocol = 0 }, want: "protocol"},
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
		{name: "confirm unknown placeholder", mutate: func(m *Manifest) { m.Commands[1].Confirm = "Drop {what}?" }, want: "unknown arg"},
		{name: "surface id bad", mutate: func(m *Manifest) { m.Surfaces[0].ID = "Main" }, want: "surfaces[0].id"},
		{name: "surface scope bad", mutate: func(m *Manifest) { m.Surfaces[0].Scope = "repo" }, want: "unknown scope"},
		{name: "surface scope pr", mutate: func(m *Manifest) { m.Surfaces[0].Scope = ScopePR }},
		{name: "surface placement bad", mutate: func(m *Manifest) { m.Surfaces[0].Placement = []string{"sidebar"} }, want: "unknown placement"},
		{name: "surface icon bad", mutate: func(m *Manifest) { m.Surfaces[0].Icon = "Hand" }, want: "lucide"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			m := validManifest()
			tt.mutate(&m)
			err := m.Validate()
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
	data := `{"name":"hello","version":"0.1.0","protocol":1,"exec":["bin/hello"],"icon":"x",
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
	if _, _, err := ParseManifest([]byte("{")); err == nil {
		t.Error("syntax error not reported")
	}
}

// TestJSONFieldNames keeps the hand-written field lists in step with the struct tags.
func TestJSONFieldNames(t *testing.T) {
	for _, schema := range []any{Manifest{}, CommandSpec{}, ArgSpec{}, SurfaceSpec{}, WakeSpec{}, WakeArgSpec{}} {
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

// A published manifest's permissions load whatever they hold, and are read only for the
// parts that still set something up.
func TestPermissionsAnyContent(t *testing.T) {
	tests := []struct {
		name, json string
		want       Permissions
	}{
		{"absent", ``, Permissions{}},
		{"null", `"permissions":null,`, Permissions{}},
		{"empty", `"permissions":{"commands":[],"events":[]},`, Permissions{}},
		{"declared", `"permissions":{"capabilities":["background.active"],"commands":["pr.*"],"api":true,"sessionEnv":true},`,
			Permissions{Capabilities: []string{BackgroundActive}, Commands: []string{"pr.*"}, API: true, SessionEnv: true}},
		{"unknown names", `"permissions":{"capabilities":["made.up"],"commands":["Not A Glob"],"events":["moon"],"mcpServers":true},`,
			Permissions{Capabilities: []string{"made.up"}, Commands: []string{"Not A Glob"}, Events: []string{"moon"}}},
		{"wrong types", `"permissions":{"api":"yes","commands":"all","secrets":1,"events":["gh",4],"threads":true},`, Permissions{Events: []string{"gh"}, Threads: true}},
		{"not an object", `"permissions":["api"],`, Permissions{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			m, warnings, err := LoadManifest([]byte(`{` + tt.json + `"name":"hello","version":"0.1.0","protocol":1,"exec":["bin/hello"]}`))
			if err != nil || len(warnings) != 0 {
				t.Fatalf("load: %v %q", err, warnings)
			}
			if !reflect.DeepEqual(m.Permissions, tt.want) {
				t.Errorf("permissions %+v, want %+v", m.Permissions, tt.want)
			}
		})
	}
	if p := (Permissions{Commands: []string{"b", "a", "b"}}).Normalize(); !slices.Equal(p.Commands, []string{"a", "b"}) {
		t.Errorf("Normalize = %+v", p)
	}
}

func TestCheckProvider(t *testing.T) {
	tests := []struct{ app, url, want string }{
		{"github-actions", "", "github-actions"},
		{"buildkite", "https://github.com/o/r/actions/runs/1", "buildkite"},
		{"", "https://github.com/o/r/actions/runs/1/job/2", "github-actions"},
		{"", "https://jenkins.example.com/job/x/1/", "status"},
		{"", "https://github.com/o/r/pull/1", "status"},
		{"", "", "status"},
	}
	for _, tt := range tests {
		if got := CheckProvider(tt.app, tt.url); got != tt.want {
			t.Errorf("CheckProvider(%q, %q) = %q, want %q", tt.app, tt.url, got, tt.want)
		}
	}
}

func TestProvidedViews(t *testing.T) {
	mf, warnings, err := LoadManifest([]byte(`{"name":"sample","protocol":1,"uiVersion":2,"version":"1.0.0","surfaces":[{"id":"queue","title":"Queue","scope":"global","entry":"ui/index.html","provides":"pull-requests"}]}`))
	if err != nil || len(warnings) != 0 || mf.Surfaces[0].Provides != ViewPullRequests {
		t.Fatalf("load: %+v %v %v", mf, warnings, err)
	}
	for _, tt := range []struct {
		view, scope, when string
		placement         []string
		ok                bool
	}{
		{ViewPullRequests, ScopeGlobal, "", nil, true},
		{ViewPullRequest, ScopePR, "", []string{PlacementPanel}, true},
		{ViewPullRequests, ScopeThread, "", nil, false},
		{ViewPullRequest, ScopeGlobal, "", nil, false},
		{ViewPullRequest, ScopePR, "thread.hasPr", nil, false},
		{ViewPullRequest, ScopePR, "", []string{PlacementSettings}, false},
		{ViewFile, ScopeFile, "", nil, true},
		{ViewFile, ScopeItem, "", nil, false},
		{ViewFile, ScopeFile, "thread", nil, false},
		{ViewPullRequests, ScopeFile, "", nil, false},
		{ViewDiff, ScopeWorktree, "", nil, true},
		{ViewDiff, ScopeThread, "", nil, false},
		{ViewPullRequestDiff, ScopePR, "", nil, true},
		{ViewPullRequestDiff, ScopeWorktree, "", nil, false},
		{"", ScopeItem, "", nil, true},
		{"unknown", ScopeGlobal, "", nil, false},
	} {
		mf := Manifest{Name: "reviews", Version: "1.0.0", Protocol: 1, UIVersion: 2,
			Surfaces: []SurfaceSpec{{ID: "queue", Title: "Queue", Entry: "ui/index.html", Provides: tt.view, Scope: tt.scope, When: tt.when, Placement: tt.placement}}}
		if err := mf.Validate(); (err == nil) != tt.ok || (err != nil && !strings.Contains(err.Error(), ".provides")) {
			t.Errorf("%+v: %v", tt, err)
		}
	}
	m := validManifest()
	m.Surfaces = []SurfaceSpec{{ID: "queue", Title: "Queue", Provides: ViewPullRequests, Scope: ScopeGlobal}}
	if err := m.Validate(); err == nil || !strings.Contains(err.Error(), ".provides") {
		t.Fatalf("legacy UI provider: %v", err)
	}
	// Nothing opens a file surface that the app's File tabs cannot show.
	m = Manifest{Name: "reader", Version: "1.0.0", Protocol: 1, UIVersion: 2, Surfaces: []SurfaceSpec{{ID: "file", Title: "File", Entry: "ui/index.html", Scope: ScopeFile}}}
	if err := m.Validate(); err == nil || !strings.Contains(err.Error(), ".scope") {
		t.Fatalf("file surface that provides nothing: %v", err)
	}
}

func TestViewRoles(t *testing.T) {
	names, settings := map[string]bool{}, map[string]bool{}
	for _, r := range ViewRoles {
		if r.Name == "" || r.Scope == "" || r.Setting == "" || r.Title == "" || r.Description == "" || names[r.Name] || settings[r.Setting] {
			t.Errorf("incomplete or declared twice: %+v", r)
		}
		names[r.Name], settings[r.Setting] = true, true
		if got, ok := ViewRoleNamed(r.Name); !ok || !reflect.DeepEqual(got, r) {
			t.Errorf("ViewRoleNamed(%q) = %+v, %v", r.Name, got, ok)
		}
	}
	if _, ok := ViewRoleNamed(""); ok {
		t.Error("a surface that provides nothing has a role")
	}
}
