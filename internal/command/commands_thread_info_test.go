package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/layout/layouttest"
)

// thread.info keeps a thread's info card shown or hidden in the layout, per
// thread.
func TestThreadInfo(t *testing.T) {
	const a = "s-aaaa00000001"
	fixture := func(t *testing.T, values map[string]string) layoutFixture {
		t.Helper()
		f := layoutFixture{reg: command.NewRegistry(), store: layouttest.New(nil), thread: &commandtest.Thread{}}
		deps := command.LayoutDeps{Layout: f.store, Thread: f.thread}
		if values != nil {
			deps.Settings = valuesSettings{values: values}
		}
		if err := command.RegisterLayout(f.reg, deps); err != nil {
			t.Fatal(err)
		}
		f.store.Put(seeded())
		return f
	}
	info := func(f layoutFixture, thread string) *bool {
		if ts := f.state().Threads[thread]; ts != nil {
			return ts.Info
		}
		return nil
	}
	answer := func(t *testing.T, res command.Result) command.ThreadInfoResult {
		t.Helper()
		var out command.ThreadInfoResult
		b, err := json.Marshal(res.JSON)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(b, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	tests := []struct {
		name     string
		settings map[string]string
		args     map[string]string
		want     bool
	}{
		{"a toggle of a thread never toggled hides it (the setting's default: shown)", nil, nil, false},
		{"with the setting on, likewise", map[string]string{"layout.thread_info": "true"}, nil, false},
		{"with the setting off, a toggle shows it", map[string]string{"layout.thread_info": "false"}, nil, true},
		{"--open shows it", nil, map[string]string{"open": "true"}, true},
		{"--open=false hides it", nil, map[string]string{"open": "false"}, false},
		{"--open=false on a hidden one leaves it hidden", map[string]string{"layout.thread_info": "false"}, map[string]string{"open": "false"}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := fixture(t, tt.settings)
			// The focused tab's thread (A, in p-left) by default.
			got := answer(t, f.must(t, fromApp, "thread.info", tt.args))
			if got.ThreadID != a || got.Open != tt.want {
				t.Errorf("answer %+v; want thread %s open %v", got, a, tt.want)
			}
			if v := info(f, a); v == nil || *v != tt.want {
				t.Errorf("stored %v; want %v", v, tt.want)
			}
		})
	}

	t.Run("a second toggle undoes the first, and other threads keep theirs", func(t *testing.T) {
		f := fixture(t, nil)
		f.must(t, fromApp, "thread.info", nil)
		f.must(t, fromApp, "thread.info", map[string]string{"thread": "s-bbbb00000002", "open": "true"})
		f.must(t, fromApp, "thread.info", nil)
		if v := info(f, a); v == nil || !*v {
			t.Errorf("A: %v; want shown again", v)
		}
		if v := info(f, "s-bbbb00000002"); v == nil || !*v {
			t.Errorf("B: %v; want shown", v)
		}
	})

	t.Run("refusals", func(t *testing.T) {
		f := fixture(t, nil)
		// A key of the window's (Internal): a thread or the CLI is told it is the app's own.
		var absent *command.AbsentError
		for _, uctx := range []command.Context{fromThread, fromCLI} {
			if _, err := f.run(t, uctx, "thread.info", map[string]string{"thread": a}); !errors.As(err, &absent) {
				t.Errorf("from %+v: %v", uctx, err)
			}
		}
		// The focused tab belongs to no thread: the Pull Requests page.
		f.must(t, fromApp, "tab.focus", map[string]string{"tab": "t-prs"})
		onPRs := command.Context{Window: true, ActiveView: "pullrequests"}
		if _, err := f.run(t, onPRs, "thread.info", nil); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("no thread focused: %v", err)
		}
	})
}

// noSettings is a settings store that is not there.
type noSettings struct {
	codefoundryv1connect.UnimplementedSettingsServiceHandler
}

func (noSettings) Get(context.Context) (*v1.SettingsSnapshot, error) {
	return nil, connect.NewError(connect.CodeUnimplemented, nil)
}

// valuesSettings is a SettingsBackend whose Get returns fixed values (an older daemon's,
// or a hand-edited file's).
type valuesSettings struct {
	noSettings
	values map[string]string
}

func (s valuesSettings) Get(context.Context) (*v1.SettingsSnapshot, error) {
	return &v1.SettingsSnapshot{Values: s.values}, nil
}
