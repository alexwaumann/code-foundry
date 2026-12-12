package command_test

import (
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
)

func TestEmberResetOnlyFromSettings(t *testing.T) {
	f := newEmberFixture(t)
	f.invoke(t, "ember.enable", nil)
	ctx := t.Context()
	settings := command.Context{ActiveView: "settings"}
	review, err := f.reg.Invoke(ctx, settings, "ember.reset.review", nil)
	if err != nil {
		t.Fatal(err)
	}
	args := map[string]string{"confirmation": "RESET", "token": review.JSON.(ember.ResetReview).Token}
	for _, c := range []command.Context{
		{},
		{Origin: command.OriginCLI, ActiveView: "settings"},
		{Origin: command.OriginCLI, ActiveThreadID: f.store.Snapshot().Status.ThreadID},
		{Origin: command.OriginPlugin, ActiveView: "settings"},
		{Origin: command.OriginPage, ActiveView: "settings"},
	} {
		for name, a := range map[string]map[string]string{"ember.reset.review": nil, "ember.reset.apply": args, "ember.archive.list": nil, "ember.archive.read": {"id": "any"}} {
			if _, err := f.reg.Invoke(ctx, c, name, a, command.Confirmed(true)); connect.CodeOf(err) != connect.CodePermissionDenied {
				t.Errorf("%s %+v: %v", name, c, err)
			}
		}
	}
	if _, err := f.reg.Invoke(ctx, command.Context{ActiveView: "thread"}, "ember.reset.apply", args, command.Confirmed(true)); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatal(err)
	}
	if _, err := f.reg.Invoke(ctx, settings, "ember.reset.apply", args); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatal(err)
	}
	if _, err := f.reg.Invoke(ctx, settings, "ember.reset.apply", args, command.Confirmed(true)); err != nil {
		t.Fatal(err)
	}
}
