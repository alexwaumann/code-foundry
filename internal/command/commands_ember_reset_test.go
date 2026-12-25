package command_test

import (
	"errors"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
)

func TestEmberResetOnlyFromSettings(t *testing.T) {
	f := newEmberFixture(t)
	f.turn(t, true)
	ctx := t.Context()
	settings := command.Context{Window: true, ActiveView: "settings"}
	review, err := f.reg.Invoke(ctx, settings, "ember.reset.prepare", nil)
	if err != nil {
		t.Fatal(err)
	}
	args := map[string]string{"confirmation": "RESET", "token": review.JSON.(command.EmberResetPrepared).Token}
	for _, c := range []struct {
		command.Context
		user bool // the user's own terminal, which reads the old chats too
	}{
		{},
		{Context: command.Context{ActiveView: "settings"}}, // it says it is the window, and has no credential of one
		{Context: command.Context{Thread: "s-1", ActiveView: "settings"}},
		{Context: command.Context{Origin: command.OriginCLI, ActiveView: "settings"}, user: true},
		{Context: command.Context{Origin: command.OriginCLI, ActiveThreadID: f.store.Snapshot().Status.ThreadID}},
		{Context: command.Context{Thread: f.store.Snapshot().Status.ThreadID, Agent: true, Origin: command.OriginCLI}},
		{Context: command.Context{Origin: command.OriginPlugin, Window: true, ActiveView: "settings"}},
		{Context: command.Context{Origin: command.OriginPage, Window: true, ActiveView: "settings"}},
	} {
		for name, a := range map[string]map[string]string{"ember.reset.prepare": nil, "ember.reset.apply": args, "ember.archive.list": nil, "ember.archive.read": {"id": "any"}} {
			runs := c.user && strings.HasPrefix(name, "ember.archive.")
			if _, err := f.reg.Invoke(ctx, c.Context, name, a, command.Confirmed(true)); errors.Is(err, command.ErrUnavailable) == runs {
				t.Errorf("%s %+v: %v", name, c.Context, err)
			}
		}
	}
	if _, err := f.reg.Invoke(ctx, command.Context{Window: true, ActiveView: "thread"}, "ember.reset.apply", args, command.Confirmed(true)); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatal(err)
	}
	if _, err := f.reg.Invoke(ctx, settings, "ember.reset.apply", args); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatal(err)
	}
	if _, err := f.reg.Invoke(ctx, settings, "ember.reset.apply", args, command.Confirmed(true)); err != nil {
		t.Fatal(err)
	}
}
