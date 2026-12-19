package pluginsdk

import (
	"strings"
	"testing"
)

func TestSkillName(t *testing.T) {
	tests := []struct{ plugin, folder, want string }{
		{"hello", "hello", "hello"},
		{"hello", "setup", "hello-setup"},
		{"test-watcher", "setup", "test-watcher-setup"},
	}
	for _, tt := range tests {
		if got := SkillName(tt.plugin, tt.folder); got != tt.want {
			t.Errorf("SkillName(%q, %q) = %q, want %q", tt.plugin, tt.folder, got, tt.want)
		}
	}
}

func TestCheckSkillName(t *testing.T) {
	tests := []struct {
		name string
		err  string
	}{
		{"hello", ""},
		{"hello-setup2", ""},
		{strings.Repeat("a", 64), ""},
		{strings.Repeat("a", 65), "longer than 64"},
		{"Hello", "lower-case"},
		{"hello--x", "single hyphens"},
		{"hello-", "single hyphens"},
		{"hello_x", "lower-case"},
		{"my-claude-x", `contains "claude"`},
		{"anthropic", `contains "anthropic"`},
	}
	for _, tt := range tests {
		err := CheckSkillName(tt.name)
		if (err == nil) != (tt.err == "") || (err != nil && !strings.Contains(err.Error(), tt.err)) {
			t.Errorf("CheckSkillName(%q) = %v, want %q", tt.name, err, tt.err)
		}
	}
}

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
		err := m.Validate()
		if (err == nil) != (tt.err == "") || (err != nil && !strings.Contains(err.Error(), tt.err)) {
			t.Errorf("skills %q: %v, want %q", tt.dir, err, tt.err)
		}
	}
	m := base
	m.Name, m.Exec = "skills", nil
	if err := m.Validate(); err == nil || !strings.Contains(err.Error(), "reserved") {
		t.Errorf("a plugin named skills: %v", err)
	}
	// Skills alone are no plugin: it still needs an executable or a page.
	m = Manifest{Name: "only", Version: "1.0.0", Protocol: ProtocolVersion, Skills: "skills"}
	if err := m.Validate(); err == nil || !strings.Contains(err.Error(), "exec") {
		t.Errorf("a skill-only plugin: %v", err)
	}
}
