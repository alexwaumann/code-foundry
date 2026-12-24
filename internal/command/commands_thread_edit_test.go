package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/api"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/internal/store/thread/threadtest"
)

// permissionRefused is a thread whose Claude refuses a permission change, as a setup does.
type permissionRefused struct{ *api.Thread }

func (permissionRefused) SetPermissionMode(context.Context, string, v1.PermissionMode) (*v1.Thread, error) {
	return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("the thread is being set up"))
}

// workspaceRefused is a thread whose store refuses the workspace in words that name the field.
type workspaceRefused struct{ *api.Thread }

func (workspaceRefused) SetWorkspace(context.Context, string, string) (*v1.Thread, error) {
	return nil, connect.NewError(connect.CodeNotFound, errors.New(`workspace: not found: no workspace "nowhere"`))
}

// thread.edit with several fields applies all of them or none: a failure undoes what went
// before it, the last first, and says so. Reasoning goes last, as it restarts Claude.
func TestThreadEditAllOrNone(t *testing.T) {
	edit := map[string]string{"thread": "s1", "budget": "5", "model": "claude-sonnet-5-5[1m]", "permission": "auto", "effort": "high"}
	put := func(fake *threadtest.Fake) {
		fake.Put(thread.Thread{ID: "s1", Name: "fix", State: thread.StateConnected, Model: "claude-opus-5-5[1m]", Effort: "medium"})
	}

	t.Run("all", func(t *testing.T) {
		reg, fake := newThreadRegistry(t)
		put(fake)
		res, err := reg.Invoke(context.Background(), command.Context{}, "thread.edit", edit)
		if err != nil {
			t.Fatal(err)
		}
		const want = "thread fix (s1): budget $5.00 (spent $0.00); uses Sonnet 5.5; runs auto; restarts with reasoning high"
		if res.Message != want {
			t.Errorf("message %q, want %q", res.Message, want)
		}
		wantCalls := []string{"SetBudget s1 5", "SetModel s1 claude-sonnet-5-5[1m]", "SetPermissionMode s1 3", "SetEffort s1 high"}
		if got := fake.Calls(); !slices.Equal(got, wantCalls) {
			t.Errorf("calls %q, want %q", got, wantCalls)
		}
	})

	t.Run("none", func(t *testing.T) {
		b := bus.New()
		fake := threadtest.New(b)
		reg := command.NewRegistry()
		if err := command.RegisterThread(reg, permissionRefused{api.NewThread(fake, b)}); err != nil {
			t.Fatal(err)
		}
		put(fake)
		_, err := reg.Invoke(context.Background(), command.Context{}, "thread.edit", edit)
		if connect.CodeOf(err) != connect.CodeFailedPrecondition || !strings.HasPrefix(err.Error(), "permission: ") || !strings.HasSuffix(err.Error(), "; nothing changed") {
			t.Fatalf("err = %v, want the refusal, and that nothing changed", err)
		}
		// Undone the last first; reasoning was never asked for.
		wantCalls := []string{"SetBudget s1 5", "SetModel s1 claude-sonnet-5-5[1m]", "SetModel s1 claude-opus-5-5[1m]", "SetBudget s1 0"}
		if got := fake.Calls(); !slices.Equal(got, wantCalls) {
			t.Errorf("calls %q, want %q", got, wantCalls)
		}
		s, _ := fake.Get(context.Background(), "s1")
		if s.Model != "claude-opus-5-5[1m]" || s.BudgetUSD != 0 || s.Effort != "medium" {
			t.Errorf("thread %+v, want it as it was", s)
		}
	})

	t.Run("a refusal that names its field", func(t *testing.T) {
		b := bus.New()
		fake := threadtest.New(b)
		reg := command.NewRegistry()
		if err := command.RegisterThread(reg, workspaceRefused{api.NewThread(fake, b)}); err != nil {
			t.Fatal(err)
		}
		put(fake)
		_, err := reg.Invoke(context.Background(), command.Context{}, "thread.edit", map[string]string{"thread": "s1", "workspace": "nowhere"})
		if err == nil || !strings.Contains(err.Error(), "workspace: not found") || strings.Contains(err.Error(), "workspace: workspace:") {
			t.Fatalf("err = %v, want the refusal with its field named once", err)
		}
	})

	t.Run("nothing to change", func(t *testing.T) {
		reg, fake := newThreadRegistry(t)
		if _, err := reg.Invoke(context.Background(), command.Context{}, "thread.edit", map[string]string{"thread": "s1"}); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("err = %v, want a usage error", err)
		}
		if got := fake.Calls(); len(got) != 0 {
			t.Errorf("calls %q", got)
		}
	})
}
