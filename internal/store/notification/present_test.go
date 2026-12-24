package notification_test

import (
	"cmp"
	"context"
	"maps"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/notification/notificationtest"
)

func TestActionPresent(t *testing.T) {
	open := func(args map[string]string) notification.Action {
		return notification.Action{Label: "Open PR", Kind: notification.KindCommand, Command: "pr.open", Args: args}
	}
	task := func(args map[string]string) notification.Action {
		return notification.Action{Label: "Review in new thread", Kind: notification.KindCommand, Command: "pr.task", Args: args}
	}
	for _, tt := range []struct {
		name   string
		source string
		action notification.Action
		want   map[string]string
		verb   string // the command it runs, when it is not the one stored
	}{
		{name: "a github card from before 1.0.0 opens the pull request with pr.open", source: notification.SourceGitHub,
			action: notification.Action{Label: "Open PR", Kind: notification.KindCommand, Command: "view.open.pr", Args: map[string]string{"repo": "acme/web", "number": "7", "focus": "true"}},
			want:   map[string]string{"repo": "acme/web", "number": "7", "focus": "true"}, verb: "pr.open"},
		{name: "and its review is the kind review", source: notification.SourceGitHub,
			action: task(map[string]string{"repo": "acme/web", "number": "7", "kind": "review-request", "clone": "false"}),
			want:   map[string]string{"repo": "acme/web", "number": "7", "kind": "review", "clone": "false"}},
		{name: "a review of today is as it is", source: notification.SourceGitHub,
			action: task(map[string]string{"repo": "acme/web", "number": "7", "kind": "review"}),
			want:   map[string]string{"repo": "acme/web", "number": "7", "kind": "review"}},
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
		{name: "a plugin card from before 1.0.0 names its plugin plugin", source: notification.SourcePlugins,
			action: notification.Action{Label: "Restart", Kind: notification.KindCommand, Command: "plugin.restart", Args: map[string]string{"name": "hello"}},
			want:   map[string]string{"plugin": "hello"}},
		{name: "and so does its update", source: notification.SourcePlugins,
			action: notification.Action{Label: "Update", Kind: notification.KindCommand, Command: "plugin.update", Args: map[string]string{"name": "hello"}},
			want:   map[string]string{"plugin": "hello"}},
		{name: "a plugin card of today is as it is", source: notification.SourcePlugins,
			action: notification.Action{Label: "Restart", Kind: notification.KindCommand, Command: "plugin.restart", Args: map[string]string{"plugin": "hello"}},
			want:   map[string]string{"plugin": "hello"}},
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
			if want := cmp.Or(tt.verb, tt.action.Command); got.Command != want {
				t.Errorf("command %s, want %s", got.Command, want)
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

// A GitHub card stored before the pull request commands took --repo names the repository
// repo-slug, and before 1.0.0 its Open PR was view.open.pr. The poll posts it again with repo and pr.open: that is the same content, so a card the user
// dismissed stays dismissed after an upgrade, and the database keeps what it has.
func TestEarlierVersionCardIsSameContent(t *testing.T) {
	ctx := context.Background()
	s := notificationtest.New(t, notificationtest.Options{})
	const stored = `[{"label":"Open PR","kind":"command","command":"view.open.pr","args":{"focus":"true","number":"7","repo-slug":"acme/web"},"resolves":false},` +
		`{"label":"Fix in a thread","kind":"start","prompt":"Fix it","project_id":"web","resolves":true}]`
	at := notificationtest.T0.Add(-time.Hour).UnixMilli()
	for _, row := range []struct{ id, key, state string }{{"n-000000000001", "acme/web#7/dismissed", "dismissed"}, {"n-000000000002", "acme/web#7/shown", "active"}} {
		if _, err := s.DB.ExecContext(ctx, `INSERT INTO notifications (id, source, key, level, time_sensitive, title, body, thread_id, actions,
			show_at, state, created_at, updated_at, arrived_at, snoozed_until, seen) VALUES (?, 'github', ?, 'warning', 0, 'Merge conflicts', 'acme/web', '', ?, 0, ?, ?, ?, ?, 0, 1)`,
			row.id, row.key, stored, row.state, at, at, at); err != nil {
			t.Fatal(err)
		}
	}
	s.Reopen(t)
	for _, tt := range []struct{ id, key string }{{"n-000000000001", "acme/web#7/dismissed"}, {"n-000000000002", "acme/web#7/shown"}} {
		before, err := s.Get(tt.id)
		if err != nil {
			t.Fatal(err)
		}
		res, err := s.Post(ctx, notification.Post{Source: notification.SourceGitHub, Key: tt.key, Level: notification.LevelWarning,
			Title: "Merge conflicts", Body: "acme/web", Actions: []notification.ActionSpec{
				{Action: notification.Action{Label: "Open PR", Kind: notification.KindCommand, Command: "pr.open",
					Args: map[string]string{"repo": "acme/web", "number": "7", "focus": "true"}}, Resolves: new(false)},
				{Action: notification.Action{Label: "Fix in a thread", Kind: notification.KindStart, Prompt: "Fix it", ProjectID: "web"}},
			}})
		if err != nil {
			t.Fatal(err)
		}
		if res.Outcome != notification.OutcomeUnchanged || res.Notification.State != before.State {
			t.Errorf("%s: re-post = %s, %s; want unchanged and %s", tt.id, res.Outcome, res.Notification.State, before.State)
		}
		var actions string
		if err := s.DB.QueryRowContext(ctx, `SELECT actions FROM notifications WHERE id = ?`, tt.id).Scan(&actions); err != nil || actions != stored {
			t.Errorf("%s: stored actions = %s, %v; want them as they were", tt.id, actions, err)
		}
	}
}
