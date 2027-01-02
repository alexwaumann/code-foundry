package daemon

import (
	"maps"
	"testing"

	core "github.com/alexwaumann/code-foundry/internal/layout"
)

// A tab follows a located folder by its path params only: a file in it, a checkout at it or
// inside it. Another folder, one beside it with the same start, and other params stay.
func TestMovedParams(t *testing.T) {
	tests := []struct {
		name   string
		params map[string]string
		want   map[string]string
	}{
		{"a file in it", map[string]string{"path": "/src/app/README.md", "line": "3"}, map[string]string{"path": "/code/app/README.md", "line": "3"}},
		{"its checkout", map[string]string{core.WorktreeParam: "/src/app"}, map[string]string{core.WorktreeParam: "/code/app"}},
		{"a worktree inside it", map[string]string{core.WorktreeParam: "/src/app/.worktrees/x"}, map[string]string{core.WorktreeParam: "/code/app/.worktrees/x"}},
		{"a folder beside it", map[string]string{"path": "/src/app-api/x.go"}, nil},
		{"no path", map[string]string{"thread": "s-1"}, nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			before := maps.Clone(tt.params)
			got := movedParams(tt.params, "/src/app", "/code/app")
			if !maps.Equal(got, tt.want) || (tt.want == nil) != (got == nil) {
				t.Errorf("movedParams = %v, want %v", got, tt.want)
			}
			if !maps.Equal(tt.params, before) {
				t.Errorf("the tab's params were changed in place: %v", tt.params)
			}
		})
	}
}
