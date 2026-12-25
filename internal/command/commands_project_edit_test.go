package command_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// project.edit --include-ignored sends the whole list, split at commas; "" clears it.
func TestProjectEditIncludeIgnored(t *testing.T) {
	projects := []*v1.Project{{Id: "p1", Name: "repo", Worktrees: []*v1.Worktree{{Path: "/src/repo"}}}}
	tests := []struct {
		name    string
		c       command.Context
		args    map[string]string
		wantErr error
		wantReq commandtest.SetIncludeIgnored
		wantMsg string
	}{
		{name: "patterns", args: map[string]string{"project": "repo", "include-ignored": " .env* , docs/scratch/,, "},
			wantReq: commandtest.SetIncludeIgnored{ID: "p1", Patterns: []string{".env*", "docs/scratch/"}},
			wantMsg: "includes ignored files matching .env*, docs/scratch/"},
		{name: "an empty text clears", c: command.Context{ActiveProjectID: "p1"}, args: map[string]string{"include-ignored": ""},
			wantReq: commandtest.SetIncludeIgnored{ID: "p1"}, wantMsg: "no ignored files of its own"},
		{name: "none is a pattern", args: map[string]string{"project": "repo", "include-ignored": "none"},
			wantReq: commandtest.SetIncludeIgnored{ID: "p1", Patterns: []string{"none"}}, wantMsg: "includes ignored files matching none"},
		{name: "nothing to change", args: map[string]string{"project": "repo"}, wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := newRegistry()
			b := &commandtest.Project{Projects: projects}
			if err := command.RegisterProject(reg, b, nil); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), tt.c, "project.edit", tt.args)
			if !errors.Is(err, tt.wantErr) {
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if tt.wantErr != nil {
				return
			}
			reqs := b.Requests()
			if len(reqs) == 0 || !commandtest.Equal(reqs[len(reqs)-1], tt.wantReq) {
				t.Errorf("requests = %v, want last %v", reqs, tt.wantReq)
			}
			if !strings.Contains(res.Message, tt.wantMsg) {
				t.Errorf("message = %q, want %q", res.Message, tt.wantMsg)
			}
		})
	}
}
