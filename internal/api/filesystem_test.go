package api

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/fsx"
)

func TestProjectRegisterOutsideHome(t *testing.T) {
	fake, _, c := newProjectServer(t)
	fake.AllowedRoot = "/Users/me"
	_, err := c.Register(context.Background(), connect.NewRequest(&v1.RegisterProjectRequest{Path: "/opt/proj"}))
	if connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatalf("Register outside home err = %v, want InvalidArgument", err)
	}
}

func TestReadFileErrorCodes(t *testing.T) {
	tests := []struct {
		name string
		err  error
		want connect.Code
	}{
		{"outside home", fmt.Errorf("%w: /etc/hosts is outside your home directory", fsx.ErrInvalidArgument), connect.CodeInvalidArgument},
		{"macOS privacy", fmt.Errorf("wrapped: %w", fsx.ErrNotPermitted), connect.CodePermissionDenied},
		{"not writable", fmt.Errorf("wrapped: %w", fsx.ErrNotWritable), connect.CodeFailedPrecondition},
		{"disk full", fmt.Errorf("wrapped: %w", fsx.ErrDiskFull), connect.CodeResourceExhausted},
		{"anything else", errors.New("fsx: read /x: input/output error"), connect.CodeInternal},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := connect.CodeOf(fileError(tt.err)); got != tt.want {
				t.Errorf("code = %v, want %v", got, tt.want)
			}
		})
	}
}
