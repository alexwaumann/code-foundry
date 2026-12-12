package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMigration(t *testing.T) {
	for _, tt := range []struct {
		name, fields             string
		missing, manual, changed bool
	}{
		{"frontend", `"surfaces":[{"id":"page","title":"Page","entry":"ui/index.html"}]`, false, false, true},
		{"missing asset", `"surfaces":[{"id":"page","title":"Page","entry":"ui/index.html"}]`, true, true, false},
		{"layout", `"exec":["app"],"surfaces":[{"id":"page","title":"Page"}]`, false, true, false},
		{"backend page", `"exec":["app"],"surfaces":[{"id":"page","title":"Page","entry":"ui/index.html"}]`, false, true, false},
		{"backend only", `"exec":["app"]`, false, false, false},
		{"current", `"uiVersion":2,"surfaces":[{"id":"page","title":"Page","entry":"ui/index.html"}]`, false, false, false},
		{"future", `"uiVersion":3,"surfaces":[{"id":"page","title":"Page","entry":"ui/index.html"}]`, false, true, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			d := t.TempDir()
			p := filepath.Join(d, "plugin.json")
			original := `{"name":"demo","protocol":1,"version":"1.0.0","extension":9007199254740993,` + tt.fields + `}`
			if err := os.WriteFile(p, []byte(original), 0600); err != nil {
				t.Fatal(err)
			}
			if !tt.missing {
				if err := os.Mkdir(filepath.Join(d, "ui"), 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(d, "ui", "index.html"), []byte("<p>Hello</p>"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			read := func() string {
				b, err := os.ReadFile(p)
				if err != nil {
					t.Fatal(err)
				}
				return string(b)
			}
			var out bytes.Buffer
			err := run([]string{"check", d}, &out)
			if (err != nil) != (tt.manual || tt.changed) || read() != original {
				t.Fatalf("check: %v, %s", err, out.String())
			}
			err = run([]string{"migrate", d}, &out)
			if (err != nil) != tt.manual {
				t.Fatalf("migrate: %v, %s", err, out.String())
			}
			got := read()
			if (got != original) != tt.changed || !strings.Contains(got, "9007199254740993") {
				t.Fatalf("bad write: %s", got)
			}
			if tt.changed {
				if err := run([]string{"migrate", d}, &out); err != nil || read() != got {
					t.Fatalf("repeat: %v, %s", err, read())
				}
				if fi, err := os.Stat(p); err != nil || fi.Mode().Perm() != 0600 {
					t.Fatal("manifest permissions changed")
				}
			}
		})
	}
}
