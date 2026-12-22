package command_test

import (
	"errors"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
)

func TestEmberResetOnlyFromSettings(t *testing.T) {
	f := newEmberFixture(t)
	f.invoke(t, "ember.enable", nil)
	ctx := t.Context()
	settings := command.Context{Window: true, ActiveView: "settings"}
	review, err := f.reg.Invoke(ctx, settings, "ember.reset.prepare", nil)
	if err != nil {
		t.Fatal(err)
	}
	args := map[string]string{"confirmation": "RESET", "token": review.JSON.(command.EmberResetPrepared).Token}
	for _, c := range []command.Context{
		{},
		{ActiveView: "settings"}, // it says it is the window, and has no credential of one
		{Thread: "s-1", ActiveView: "settings"},
		{Origin: command.OriginCLI, ActiveView: "settings"},
		{Origin: command.OriginCLI, ActiveThreadID: f.store.Snapshot().Status.ThreadID},
		{Origin: command.OriginPlugin, Window: true, ActiveView: "settings"},
		{Origin: command.OriginPage, Window: true, ActiveView: "settings"},
	} {
		for name, a := range map[string]map[string]string{"ember.reset.prepare": nil, "ember.reset.apply": args, "ember.archive.list": nil, "ember.archive.read": {"id": "any"}} {
			if _, err := f.reg.Invoke(ctx, c, name, a, command.Confirmed(true)); !errors.Is(err, command.ErrUnavailable) {
				t.Errorf("%s %+v: %v", name, c, err)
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
