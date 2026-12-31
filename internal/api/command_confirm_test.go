package api

import (
	"context"
	"errors"
	"testing"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

func TestCommandInvokeConfirm(t *testing.T) {
	r := command.NewRegistry()
	ran := 0
	if err := r.Register(command.Command{
		Name: "thread.remove", Title: "Remove Thread", Category: "Thread",
		Args:    []command.ArgSpec{{Name: "id", Type: command.String, Required: true, Context: command.ContextThread, Positional: true}},
		Confirm: "Remove thread {id}?", ConfirmLabel: "Remove",
		Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			ran++
			return command.Result{Message: "removed"}, nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	h := NewCommand(r)
	ctx := context.Background()

	list, err := h.List(ctx, connect.NewRequest(&v1.ListCommandsRequest{IncludeUnavailable: true}))
	if err != nil {
		t.Fatal(err)
	}
	c := list.Msg.GetCommands()[0]
	if !c.GetRequiresConfirmation() || !c.GetArgs()[0].GetPositional() {
		t.Fatalf("listed = %v, want requires_confirmation and a positional arg", c)
	}

	_, err = h.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{Name: "thread.remove", Args: map[string]string{"id": "s1"},
		Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}}))
	var ce *connect.Error
	if !errors.As(err, &ce) || ce.Code() != connect.CodeFailedPrecondition {
		t.Fatalf("err = %v, want FailedPrecondition", err)
	}
	var got *v1.ConfirmationRequired
	for _, d := range ce.Details() {
		if m, derr := d.Value(); derr == nil {
			if cr, ok := m.(*v1.ConfirmationRequired); ok {
				got = cr
			}
		}
	}
	if got == nil || got.GetMessage() != "Remove thread s1?" || got.GetCommand() != "thread.remove" || got.GetTitle() != "Remove Thread" || got.GetConfirmLabel() != "Remove" {
		t.Fatalf("detail = %v", got)
	}
	if ran != 0 {
		t.Fatal("ran without confirmation")
	}
	if got.GetTone() != "" {
		t.Fatalf("tone = %q, want none (the warning look)", got.GetTone())
	}

	res, err := h.Invoke(ctx, connect.NewRequest(&v1.InvokeCommandRequest{
		Name: "thread.remove", Args: map[string]string{"id": "s1"}, Confirmed: true,
	}))
	if err != nil || res.Msg.GetMessage() != "removed" || ran != 1 {
		t.Fatalf("confirmed invoke = %v, %v (ran %d)", res, err, ran)
	}
}

// A second-stage confirmation from Run carries its args and declined result.
func TestCommandInvokeSecondStage(t *testing.T) {
	r := command.NewRegistry()
	if err := r.Register(command.Command{
		Name: "x.clean", Title: "Clean", Category: "X",
		Args: []command.ArgSpec{{Name: "force", Type: command.Bool}},
		Run: func(_ context.Context, _ command.Context, a command.Args) (command.Result, error) {
			if a.Bool("force") {
				return command.Result{Message: "forced"}, nil
			}
			return command.Result{}, &command.ConfirmError{
				Command: "x.clean", Title: "Delete Uncommitted Work", Message: "Delete it?",
				Args: map[string]string{"force": "true"}, Declined: &command.Result{Message: "kept 1", JSON: map[string]int{"kept": 1}},
			}
		},
	}); err != nil {
		t.Fatal(err)
	}
	_, err := NewCommand(r).Invoke(context.Background(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "x.clean", Confirmed: true}))
	var ce *connect.Error
	if !errors.As(err, &ce) || ce.Code() != connect.CodeFailedPrecondition {
		t.Fatalf("err = %v, want FailedPrecondition", err)
	}
	var got *v1.ConfirmationRequired
	for _, d := range ce.Details() {
		if m, derr := d.Value(); derr == nil {
			if cr, ok := m.(*v1.ConfirmationRequired); ok {
				got = cr
			}
		}
	}
	if got == nil || got.GetArgs()["force"] != "true" || got.GetDeclined().GetMessage() != "kept 1" || got.GetDeclined().GetResultJson() != `{"kept":1}` {
		t.Fatalf("detail = %v", got)
	}
}

// A plugin's consent reaches the window in parts beside its words.
func TestCommandInvokeConsentParts(t *testing.T) {
	parts := &v1.PluginConsent{Name: "Hello", Version: "0.1.0", Source: "the folder /src/hello", Program: []string{"bin/hello"}, Skills: 2}
	r := command.NewRegistry()
	if err := r.Register(command.Command{
		Name: "x.enable", Title: "Enable", Category: "X",
		Confirm: "Enable Hello 0.1.0?", ConfirmLabel: "Enable", Consent: true,
		ConsentParts: func(context.Context, command.Context, command.Args, string) *v1.PluginConsent { return parts },
		Run: func(context.Context, command.Context, command.Args) (command.Result, error) {
			return command.Result{Message: "enabled"}, nil
		},
	}); err != nil {
		t.Fatal(err)
	}
	_, err := NewCommand(r).Invoke(context.Background(), connect.NewRequest(&v1.InvokeCommandRequest{Name: "x.enable", Context: &v1.UiContext{Origin: v1.CallOrigin_CALL_ORIGIN_CLI}}))
	var ce *connect.Error
	if !errors.As(err, &ce) || ce.Code() != connect.CodeFailedPrecondition {
		t.Fatalf("err = %v, want FailedPrecondition", err)
	}
	var got *v1.ConfirmationRequired
	for _, d := range ce.Details() {
		if m, derr := d.Value(); derr == nil {
			if cr, ok := m.(*v1.ConfirmationRequired); ok {
				got = cr
			}
		}
	}
	if got == nil || got.GetMessage() != "Enable Hello 0.1.0?" || !proto.Equal(got.GetConsent(), parts) {
		t.Fatalf("detail = %v", got)
	}
}
