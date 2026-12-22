package pluginsdk

import (
	"strings"
	"testing"
)

func TestManifestSkills(t *testing.T) {
	base := Manifest{Name: "hello", Version: "1.0.0", Protocol: ProtocolVersion, Exec: []string{"bin/hello"}}
	tests := []struct {
		dir string
		err string
	}{
		{"", ""},
		{"skills", ""},
		{"agent/skills", ""},
		{"./skills", ""},
		{"/abs", "relative"},
		{"~/skills", "relative"},
		{"../out", "leaves"},
		{"skills/../..", "leaves"},
		{".", "a folder of the package"},
		{`a\b`, "use /"},
	}
	for _, tt := range tests {
		m := base
		m.Skills = tt.dir
		err := m.validate()
		if (err == nil) != (tt.err == "") || (err != nil && !strings.Contains(err.Error(), tt.err)) {
			t.Errorf("skills %q: %v, want %q", tt.dir, err, tt.err)
		}
	}
	m := base
	m.Name, m.Exec = "skills", nil
	if err := m.validate(); err == nil || !strings.Contains(err.Error(), "reserved") {
		t.Errorf("a plugin named skills: %v", err)
	}
	// Skills alone are no plugin: it still needs an executable or a page.
	m = Manifest{Name: "only", Version: "1.0.0", Protocol: ProtocolVersion, Skills: "skills"}
	if err := m.validate(); err == nil || !strings.Contains(err.Error(), "exec") {
		t.Errorf("a skill-only plugin: %v", err)
	}
}
