package command_test

import (
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
)

// A plugin's secrets are the user's alone, also by name: a thread is refused without a question,
// and so are a page and a plugin.
func TestSecretsAreTheUsers(t *testing.T) {
	for _, tt := range []struct {
		name   string
		caller command.Context
		user   bool
	}{
		{"the window", command.Context{Window: true, ActiveView: "settings", ActiveThreadID: "s-1"}, true},
		{"the user's terminal", command.Context{Origin: command.OriginCLI}, true},
		{"a thread", command.Context{ActiveThreadID: "s-1"}.ByAgent("s-1"), false},
		{"a thread that says it is about none", command.Context{}.ByAgent("s-1"), false},
		{"a Claude of no thread", command.Context{}.ByAgent(""), false},
		{"a page", command.Context{Window: true, Origin: command.OriginPage, ActiveView: "settings"}, false},
		{"a plugin", command.Context{Origin: command.OriginPlugin}, false},
		{"a window without its credential", command.Context{ActiveView: "settings"}, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			reg, b := pluginFixture(t)
			b.Secrets = []*v1.PluginSecret{{Key: "token"}}
			for name, args := range map[string]map[string]string{
				"plugin.secrets.list":   {"plugin": "hello"},
				"plugin.secrets.delete": {"plugin": "hello", "key": "token"},
			} {
				_, err := reg.Invoke(t.Context(), tt.caller, name, args, command.Confirmed(true))
				if tt.user && err != nil || !tt.user && connect.CodeOf(err) != connect.CodePermissionDenied {
					t.Errorf("%s: %v", name, err)
				}
			}
			if _, err := reg.Invoke(t.Context(), tt.caller, "plugin.secrets.delete", map[string]string{"plugin": "hello", "key": "token"}); !tt.user && connect.CodeOf(err) != connect.CodePermissionDenied {
				t.Errorf("it is asked before it is refused: %v", err)
			}
		})
	}
}

// A command that runs another one passes on who asks: a notification's action that the window
// runs is the user's call. notification.act is the window's, so a thread is refused it.
func TestNotificationActIsItsCallers(t *testing.T) {
	for _, caller := range []command.Context{
		command.Context{ActiveThreadID: "s-1"}.ByAgent("s-1"),
		command.Context{}.ByAgent("s-1"),
		{Window: true, ActiveView: "thread", ActiveThreadID: "s-1"},
	} {
		reg, store, calls := newNotificationRegistry(t, nil)
		n, err := store.Post(t.Context(), notification.Post{Source: notification.SourceCommand, Title: "Hi", Actions: []notification.ActionSpec{
			{Action: notification.Action{Label: "Tell", Kind: notification.KindSend, ThreadID: "s-7754a478e649", Text: "go on"}}}})
		if err != nil {
			t.Fatal(err)
		}
		_, err = reg.Invoke(t.Context(), caller, "notification.act", map[string]string{"notification": n.Notification.ID})
		if caller.Agent {
			if err == nil || len(*calls) != 0 {
				t.Errorf("%+v ran notification.act: %v", caller, err)
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		if got := (*calls)[0].uctx; !got.FromUser() || !got.ByUser() || got.SenderThread() != "" {
			t.Errorf("%+v runs it as %+v", caller, got)
		}
	}
}

// --context-thread says what a thread's call is about, and not who asks: a pull request opened
// with --context-thread= is linked to no thread.
func TestAThreadMayOpenAPullRequestForNoThread(t *testing.T) {
	const url = "https://github.com/me/repo/pull/4"
	for about, want := range map[string]int{"s-1": 1, "": 0} {
		reg := newRegistry()
		tb := &commandtest.Thread{}
		if err := command.RegisterGitOps(reg, command.GitOpsDeps{
			Backend:    &commandtest.GitOps{Op: &v1.GitOp{State: v1.GitOpState_GIT_OP_STATE_SUCCEEDED, Summary: "created", Url: url}},
			Link:       tb,
			GitHubSlug: func(command.Context) string { return "me/repo" },
		}); err != nil {
			t.Fatal(err)
		}
		caller := command.Context{ActiveThreadID: about, ActiveWorktreePath: "/gh"}.ByAgent("s-1")
		if _, err := reg.Invoke(t.Context(), caller, "pr.create", nil); err != nil {
			t.Fatal(err)
		}
		if got := len(tb.Requests()); got != want {
			t.Errorf("about %q: %d links, want %d", about, got, want)
		}
	}
}
