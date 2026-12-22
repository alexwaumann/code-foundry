package pluginsdk

import (
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

func TestManifestWakes(t *testing.T) {
	tick := func() WakeSpec {
		return WakeSpec{Name: "tick", Title: "Tick",
			Args: []WakeArgSpec{{Name: "every", Type: WakeArgDuration, Default: "10s"}}}
	}
	tests := []struct {
		name   string
		mutate func(*Manifest)
		want   string // substring of the error; "" means valid
	}{
		{name: "valid", mutate: func(*Manifest) {}},
		{name: "digit name", mutate: func(m *Manifest) { m.Wakes[0].Name = "1-tick" }, want: hostkit.NameRule},
		{name: "name uppercase", mutate: func(m *Manifest) { m.Wakes[0].Name = "Tick" }, want: "wakes[0].name"},
		{name: "name with a dot", mutate: func(m *Manifest) { m.Wakes[0].Name = "ci.done" }, want: "wakes[0].name"},
		{name: "name too long", mutate: func(m *Manifest) { m.Wakes[0].Name = strings.Repeat("a", 65) }, want: "wakes[0].name"},
		{name: "name twice", mutate: func(m *Manifest) { m.Wakes = append(m.Wakes, tick()) }, want: "declared twice"},
		{name: "title missing", mutate: func(m *Manifest) { m.Wakes[0].Title = "" }, want: "wakes[0].title"},
		{name: "arg type unknown", mutate: func(m *Manifest) { m.Wakes[0].Args[0].Type = "path" }, want: "unknown type"},
		{name: "arg duration default bad", mutate: func(m *Manifest) { m.Wakes[0].Args[0].Default = "soon" }, want: "default"},
		{name: "arg duration default zero", mutate: func(m *Manifest) { m.Wakes[0].Args[0].Default = "0s" }, want: "over zero"},
		{name: "arg context pr", mutate: func(m *Manifest) {
			m.Wakes[0].Args = append(m.Wakes[0].Args, WakeArgSpec{Name: "pr", Context: WakeContextPR, Required: true})
		}},
		{name: "arg context worktree", mutate: func(m *Manifest) { m.Wakes[0].Args[0] = WakeArgSpec{Name: "w", Context: "worktree"} }, want: "unknown context"},
		{name: "arg context on int", mutate: func(m *Manifest) {
			m.Wakes[0].Args[0] = WakeArgSpec{Name: "n", Type: WakeArgInt, Context: WakeContextThread}
		}, want: "must be a string"},
		{name: "arg required with default", mutate: func(m *Manifest) { m.Wakes[0].Args[0].Required = true }, want: "required arg"},
		{name: "arg twice", mutate: func(m *Manifest) { m.Wakes[0].Args = append(m.Wakes[0].Args, m.Wakes[0].Args[0]) }, want: "declared twice"},
		{name: "arg enum default", mutate: func(m *Manifest) {
			m.Wakes[0].Args[0] = WakeArgSpec{Name: "on", Type: WakeArgEnum, Enum: []string{"pass", "fail"}, Default: "maybe"}
		}, want: "want one of"},
		{name: "too many", mutate: func(m *Manifest) {
			for range maxWakes {
				m.Wakes = append(m.Wakes, tick())
			}
		}, want: "more than 50"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			m := validManifest()
			m.Wakes = []WakeSpec{tick()}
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

func TestParseManifestWarnsUnknownWakeFields(t *testing.T) {
	data := `{"name":"hello","version":"0.1.0","protocol":2,"exec":["bin/hello"],
	  "wakes":[{"name":"tick","title":"Tick","every":"1s","scope":"global","args":[{"name":"every","pattern":"x"}]}]}`
	m, warnings, err := LoadManifest([]byte(data))
	if err != nil {
		t.Fatal(err)
	}
	if len(m.Wakes) != 1 || m.Wakes[0].Name != "tick" {
		t.Fatalf("wakes %+v", m.Wakes)
	}
	for _, want := range []string{"wakes[0].every: unknown field", "wakes[0].scope: unknown field", "wakes[0].args[0].pattern: unknown field"} {
		if !strings.Contains(strings.Join(warnings, "\n"), want) {
			t.Errorf("missing warning %q in %q", want, warnings)
		}
	}
}

func TestWakeHint(t *testing.T) {
	for _, tt := range []struct {
		plugin, source string
		args           map[string]string
		want           string
	}{
		{"hello", "tick", nil, "code-foundry thread subscribe --plugin hello/tick"},
		{"hello", "tick", map[string]string{"every": "2s"}, "code-foundry thread subscribe --plugin hello/tick --arg every=2s"},
		{"gh-actions", "checks-done", map[string]string{"pr": "alex/cf#12", "conclusion": "failure"},
			"code-foundry thread subscribe --plugin gh-actions/checks-done --arg conclusion=failure --arg pr=alex/cf#12"},
		{"x", "y", map[string]string{"q": "a b's"}, `code-foundry thread subscribe --plugin x/y --arg 'q=a b'\''s'`},
		{"x", "y", map[string]string{"q": "$HOME"}, `code-foundry thread subscribe --plugin x/y --arg 'q=$HOME'`},
	} {
		if got := WakeHint(tt.plugin, tt.source, tt.args); got != tt.want {
			t.Errorf("WakeHint(%s, %s, %v) = %s, want %s", tt.plugin, tt.source, tt.args, got, tt.want)
		}
	}
}
