package plugin_test

import (
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// TestConsentText: the words of the consent question, which the CLI and a thread's card show and
// a yes binds to, from its parts, which the window lays out.
func TestConsentText(t *testing.T) {
	for _, tc := range []struct {
		name string
		q    plugin.Consent
		want string
	}{
		{"a program from a registry", plugin.Consent{Name: "Acme Data", Version: "1.2.0", Source: "the registry https://plugins.acme.dev/index.json", Program: []string{"bin/acme-data", "--serve"}},
			"Enable Acme Data 1.2.0? It comes from the registry https://plugins.acme.dev/index.json. It can read your files and runs programs as you (bin/acme-data --serve)."},
		{"pages only, from nowhere known", plugin.Consent{Name: "Board", Version: "1.0.0"},
			"Enable Board 1.0.0? It adds pages that can read your files and use Code Foundry for you. It runs no program of its own."},
		{"one skill", plugin.Consent{Name: "Notes", Version: "0.1.0", Program: []string{"notes"}, Skills: 1},
			"Enable Notes 0.1.0? It can read your files and runs programs as you (notes). It also teaches your agents 1 skill."},
		{"skills and a takeover", plugin.Consent{Name: "Hello", Version: "0.2.0", Source: "the folder /src/b", Program: []string{"bin/hello"}, Skills: 3,
			Takeover: "It replaces the plugin hello from the folder /src/a: 1 secret(s) will be deleted."},
			"Enable Hello 0.2.0? It comes from the folder /src/b. It can read your files and runs programs as you (bin/hello). It also teaches your agents 3 skills.\nIt replaces the plugin hello from the folder /src/a: 1 secret(s) will be deleted."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.q.Text(); got != tc.want {
				t.Errorf("Text() = %q\nwant      %q", got, tc.want)
			}
		})
	}
}
