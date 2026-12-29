package api

import (
	"errors"
	"fmt"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// A page's call that the daemon refused before any of it ran says so to the window, which may send
// it again with the next run's page; no other failure does.
func TestPageCallErrorSaysWhatDidNotRun(t *testing.T) {
	for _, tt := range []struct {
		name   string
		err    error
		notRun bool
	}{
		{"its page is not the one mounted", fmt.Errorf("%w: %w", plugin.ErrFailedPrecondition, plugin.ErrNotRun), true},
		{"refused for itself", fmt.Errorf("%w: this page cannot run plugin.enable", plugin.ErrFailedPrecondition), false},
		{"failed while it ran", errors.New("write config.toml: disk full"), false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var ce *connect.Error
			if !errors.As(pageCallError(tt.err), &ce) {
				t.Fatal("no connect error")
			}
			said := false
			for _, d := range ce.Details() {
				v, err := d.Value()
				if err != nil {
					t.Fatal(err)
				}
				if _, ok := v.(*v1.PageCallNotRun); ok {
					said = true
				}
			}
			if said != tt.notRun {
				t.Fatalf("PageCallNotRun %v, want %v: %v", said, tt.notRun, ce)
			}
		})
	}
}
