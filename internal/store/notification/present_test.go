package notification_test

import (
	"maps"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/notification"
)

func TestActionPresent(t *testing.T) {
	open := func(args map[string]string) notification.Action {
		return notification.Action{Label: "Open PR", Kind: notification.KindCommand, Command: "view.open.pr", Args: args}
	}
	for _, tt := range []struct {
		name   string
		source string
		action notification.Action
		want   map[string]string
	}{
		{name: "a github card from before --repo names its repository repo", source: notification.SourceGitHub,
			action: open(map[string]string{"repo-slug": "acme/web", "number": "7", "focus": "true"}),
			want:   map[string]string{"repo": "acme/web", "number": "7", "focus": "true"}},
		{name: "a github card of today is as it is", source: notification.SourceGitHub,
			action: open(map[string]string{"repo": "acme/web", "number": "7"}),
			want:   map[string]string{"repo": "acme/web", "number": "7"}},
		{name: "repo, when both are there, wins", source: notification.SourceGitHub,
			action: open(map[string]string{"repo": "acme/api", "repo-slug": "acme/web"}),
			want:   map[string]string{"repo": "acme/api"}},
		{name: "a review from before --clone=false starts without a clone", source: notification.SourceGitHub,
			action: open(map[string]string{"repo-slug": "acme/web", "number": "7", "no-clone": "true"}),
			want:   map[string]string{"repo": "acme/web", "number": "7", "clone": "false"}},
		{name: "a plugin's own args are its own", source: "ci",
			action: open(map[string]string{"repo-slug": "acme/web"}),
			want:   map[string]string{"repo-slug": "acme/web"}},
		{name: "only a command action has args", source: notification.SourceGitHub,
			action: notification.Action{Label: "Review", Kind: notification.KindStart, Prompt: "look", Args: map[string]string{"repo-slug": "acme/web"}},
			want:   map[string]string{"repo-slug": "acme/web"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			kept := maps.Clone(tt.action.Args)
			got := tt.action.Present(tt.source)
			if !maps.Equal(got.Args, tt.want) {
				t.Errorf("args %v, want %v", got.Args, tt.want)
			}
			if !maps.Equal(tt.action.Args, kept) {
				t.Errorf("the stored args changed to %v", tt.action.Args)
			}
			n := notification.Notification{Source: tt.source, Actions: []notification.Action{tt.action}}.Present()
			if !maps.Equal(n.Actions[0].Args, tt.want) {
				t.Errorf("notification's args %v, want %v", n.Actions[0].Args, tt.want)
			}
		})
	}
}
