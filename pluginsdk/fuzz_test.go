package pluginsdk

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/unstable/hostkit"
)

// The fuzz target for the manifest (docs/notes/plugins-9-fuzz.md), the wire's are in
// unstable/hostkit. `make fuzz` runs each briefly; regression inputs live in
// testdata/fuzz/<target>/.

// manifestSeeds are the real manifests in this repository, when the test runs inside it.
func manifestSeeds(f *testing.F) {
	for _, p := range []string{
		"../plugins/examples/hello/plugin.json", "../plugins/examples/minimal/plugin.json",
		"../internal/store/plugin/testdata/pyecho/plugin.json",
	} {
		if b, err := os.ReadFile(filepath.FromSlash(p)); err == nil {
			f.Add(b)
		}
	}
	b, _ := json.Marshal(validManifest())
	f.Add(b)
	f.Add([]byte(`{"name":"x","version":"1.0.0","protocol":2,"exec":["a"],"commands":[{"name":"n","title":"N","args":[{"name":"count","type":"int","default":"many"}]}]}`))
	f.Add([]byte(`{"name":"x","version":"1.0.0","protocol":2,"exec":["a"],"permissions":{"commands":["***",".."]}}`))
}

func FuzzParseManifest(f *testing.F) {
	manifestSeeds(f)
	f.Fuzz(func(t *testing.T, data []byte) {
		m, _, err := parseManifest(data)
		if err != nil {
			return
		}
		verr := m.validate()
		if verr != nil {
			return
		}
		for _, c := range m.Commands {
			if c.TimeoutSeconds < 0 || c.TimeoutSeconds > maxTimeoutSeconds {
				t.Fatalf("command %s timeout %d", c.Name, c.TimeoutSeconds)
			}
			for _, a := range c.Args {
				if err := checkDefault(a); err != nil {
					t.Fatalf("command %s arg %s: a valid manifest's default does not parse: %v", c.Name, a.Name, err)
				}
			}
		}
		// A valid manifest survives its own encoding.
		b, err := json.Marshal(m)
		if err != nil {
			t.Fatal(err)
		}
		m2, warnings, err := parseManifest(b)
		if err != nil || len(warnings) > 0 {
			t.Fatalf("re-parse: %v %v", err, warnings)
		}
		if err := m2.validate(); err != nil {
			t.Fatalf("re-encoded manifest no longer validates: %v", err)
		}
		b2, _ := json.Marshal(m2)
		if !bytes.Equal(b, b2) {
			t.Fatalf("not byte-stable:\n%s\n%s", b, b2)
		}
	})
}

// checkDefault parses a default the way the host's command registry does.
func checkDefault(a ArgSpec) error {
	if a.Default == "" {
		return nil
	}
	return hostkit.CheckArg(string(a.Type), a.Enum, a.Default)
}
