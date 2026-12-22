package pluginskills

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
