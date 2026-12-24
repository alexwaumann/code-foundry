package api

import (
	"context"
	"slices"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

func TestSetIncludeIgnored(t *testing.T) {
	fake := projecttest.New(nil)
	fake.Put(project.Project{ID: "p", Name: "proj", Path: "/src/proj", Git: true})
	h := NewProject(fake, bus.New())
	ctx := context.Background()
	tests := []struct {
		name string
		req  commandtest.SetIncludeIgnored
		want []string
		code connect.Code
	}{
		{name: "set", req: commandtest.SetIncludeIgnored{ID: "p", Patterns: []string{" dist/ ", ".env*", "dist/"}}, want: []string{"dist/", ".env*"}},
		{name: "cleared", req: commandtest.SetIncludeIgnored{ID: "p"}, want: nil},
		{name: "invalid", req: commandtest.SetIncludeIgnored{ID: "p", Patterns: []string{"!x"}}, code: connect.CodeInvalidArgument},
		{name: "unknown", req: commandtest.SetIncludeIgnored{ID: "nope", Patterns: []string{"x"}}, code: connect.CodeNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res, err := h.SetIncludeIgnored(ctx, tt.req.ID, tt.req.Patterns)
			if tt.code != 0 {
				if connect.CodeOf(err) != tt.code {
					t.Fatalf("err = %v, want %v", err, tt.code)
				}
				return
			}
			if err != nil || !slices.Equal(res.GetIncludeIgnored(), tt.want) {
				t.Fatalf("= %v, %v; want %q", res, err, tt.want)
			}
		})
	}
}
