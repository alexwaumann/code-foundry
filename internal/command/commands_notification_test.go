package command_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/notification"
	"github.com/alexwaumann/code-foundry/internal/store/notification/notificationtest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// call is one command the action dispatch ran.
type call struct {
	name string
	args map[string]string
	uctx command.Context
}

// newNotificationRegistry registers notification.* over a real store with the test's
// clock, and stand-ins for the verbs actions run (thread.send, thread.new, url.open)
// that record their calls; fail makes them fail.
func newNotificationRegistry(t *testing.T, fail error) (*command.Registry, *notificationtest.Store, *[]call) {
	t.Helper()
	s := notificationtest.New(t, notificationtest.Options{Threads: []string{"s-7754a478e649"}})
	r := command.NewRegistry()
	if err := command.RegisterNotification(r, command.NotificationDeps{Store: s, Now: s.Clock.Now}); err != nil {
		t.Fatal(err)
	}
	var calls []call
	stand := func(name string, args ...string) command.Command {
		var specs []command.ArgSpec
		for _, a := range args {
			specs = append(specs, command.ArgSpec{Name: a, Type: command.String})
		}
		return command.Command{Name: name, Title: name, Category: "Test", Args: specs,
			Run: func(_ context.Context, uctx command.Context, a command.Args) (command.Result, error) {
				got := map[string]string{}
				for _, n := range args {
					if a.Has(n) {
						got[n] = a.String(n)
					}
				}
				calls = append(calls, call{name: name, args: got, uctx: uctx})
				if fail != nil {
					return command.Result{}, fail
				}
				return command.Result{Message: name + " ran"}, nil
			}}
	}
	forget := stand("plugin.ci.forget", "build")
	forget.Confirm = "Forget build {build}?"
	if err := r.RegisterAll(stand("thread.send", "thread", "text"), stand("thread.new", "prompt", "project", "no-project"),
		stand("url.open", "url"), stand("plugin.ci.retry", "build"), forget, stand("plugin.restart", "plugin"),
		stand("pr.open", "repo", "number", "focus"), stand("pr.task", "repo", "number", "kind", "thread", "clone")); err != nil {
		t.Fatal(err)
	}
	return r, s, &calls
}

func TestNotificationCommands(t *testing.T) {
	r, s, _ := newNotificationRegistry(t, nil)
	ctx := context.Background()
	inv := func(name string, args map[string]string) (command.Result, error) {
		return r.Invoke(ctx, command.Context{}, name, args)
	}
	var id string
	// Steps run in order against one store.
	for _, tt := range []struct {
		name    string
		cmd     string
		args    map[string]string
		advance time.Duration
		tick    bool
		wantMsg string
		wantErr func(error) bool
		check   func(t *testing.T, res command.Result)
	}{
		{name: "list empty", cmd: "notification.list", wantMsg: "no notifications"},
		{name: "post", cmd: "notification.post", args: map[string]string{"title": "Build failed", "key": "ci", "level": "error", "time-sensitive": "true"},
			wantMsg: "posted notification n-", check: func(t *testing.T, res command.Result) {
				v := res.JSON.(command.NotificationPosted)
				id = v.Notification.ID
				if v.Outcome != "posted" || v.Notification.Source != "command" || v.Notification.Level != "error" || !v.Notification.TimeSensitive ||
					v.Notification.State != "shown" || !v.Notification.ArrivedAt.Equal(time.Date(2026, 11, 16, 9, 0, 0, 0, time.UTC)) {
					t.Errorf("post view %+v", v)
				}
			}},
		{name: "post the same", cmd: "notification.post", args: map[string]string{"title": "Build failed", "key": "ci", "level": "error", "time-sensitive": "true"},
			wantMsg: "unchanged: notification n-"},
		{name: "post changed", cmd: "notification.post", args: map[string]string{"title": "Build failed", "key": "ci", "level": "error", "body": "3 tests"},
			wantMsg: "updated notification n-"},
		// Its --json is the read notification.list's, which internal/pageop tests.
		{name: "list", cmd: "notification.list", wantMsg: "shown", check: func(t *testing.T, res command.Result) {
			if !strings.Contains(res.Message, "Build failed") || res.JSON != nil {
				t.Errorf("list %q, %+v", res.Message, res.JSON)
			}
		}},
		{name: "snooze needs until", cmd: "notification.snooze", args: map[string]string{"notification": "n-x"},
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }},
		{name: "snooze a bad until", cmd: "notification.snooze", args: map[string]string{"notification": "n-x", "until": "soonish"},
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }},
		{name: "snooze an unknown one", cmd: "notification.snooze", args: map[string]string{"notification": "n-000000000000", "until": "1h"},
			wantErr: func(err error) bool { return connect.CodeOf(err) == connect.CodeNotFound }},
		{name: "dismiss", cmd: "notification.dismiss", args: map[string]string{"notification": "<id>"}, wantMsg: "dismissed notification n-"},
		{name: "dismiss again", cmd: "notification.dismiss", args: map[string]string{"notification": "<id>"}, wantMsg: "was dismissed already"},
		{name: "post the dismissed content", cmd: "notification.post", args: map[string]string{"title": "Build failed", "key": "ci", "level": "error", "body": "3 tests"},
			wantMsg: "unchanged: notification n-", check: func(t *testing.T, res command.Result) {
				if v := res.JSON.(command.NotificationPosted); v.Notification.State != "dismissed" {
					t.Errorf("status %s, want dismissed", v.Notification.State)
				}
			}},
		{name: "list all shows the dismissed one", cmd: "notification.list", args: map[string]string{"all": "true"}, wantMsg: "dismissed"},
		{name: "post it changed", cmd: "notification.post", args: map[string]string{"title": "Build failed", "key": "ci", "level": "error", "body": "4 tests"},
			wantMsg: "posted notification n-"},
		{name: "snooze", cmd: "notification.snooze", args: map[string]string{"notification": "<id>", "until": "10m"}, wantMsg: "snoozed notification n-"},
		{name: "list snoozed", cmd: "notification.list", wantMsg: "snoozed until"},
		{name: "back after the snooze", cmd: "notification.list", advance: 10 * time.Minute, tick: true, check: func(t *testing.T, res command.Result) {
			if st := s.List(false)[0].Status(); st != "shown" {
				t.Errorf("after the snooze: %s", st)
			}
		}},
		{name: "show-at", cmd: "notification.post", args: map[string]string{"title": "Standup", "key": "standup", "show-at": "5m"},
			wantMsg: "scheduled notification n-"},
		{name: "a past show-at", cmd: "notification.post", args: map[string]string{"title": "Standup", "show-at": "-5m"},
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }},
		{name: "a thread that does not exist", cmd: "notification.post", args: map[string]string{"title": "Hi", "thread": "s-000000000000"},
			wantErr: func(err error) bool { return connect.CodeOf(err) == connect.CodeNotFound }},
		{name: "a thread by suffix", cmd: "notification.post", args: map[string]string{"title": "Thread note", "thread": "s-7754a478e649"},
			wantMsg: "asked the user to look", check: func(t *testing.T, res command.Result) {
				if v := res.JSON.(command.NotificationPosted); v.Notification.ThreadID != "s-7754a478e649" {
					t.Errorf("thread %q", v.Notification.ThreadID)
				}
			}},
		{name: "a long title", cmd: "notification.post", args: map[string]string{"title": strings.Repeat("x", 121)},
			wantErr: func(err error) bool { return errors.Is(err, command.ErrInvalidArgs) }},
		{name: "withdraw another's key", cmd: "notification.withdraw", args: map[string]string{"key": "nope"},
			wantErr: func(err error) bool { return connect.CodeOf(err) == connect.CodeNotFound }},
		{name: "withdraw", cmd: "notification.withdraw", args: map[string]string{"key": "standup"}, wantMsg: "withdrew notification n-"},
		{name: "clear", cmd: "notification.dismiss", args: map[string]string{"all": "true"}, wantMsg: "dismissed 2 notifications"},
		{name: "clear empty", cmd: "notification.dismiss", args: map[string]string{"all": "true"}, wantMsg: "no notifications to clear"},
	} {
		s.Clock.Advance(tt.advance)
		if tt.tick {
			s.Tick()
		}
		args := maps.Clone(tt.args)
		if args["notification"] == "<id>" {
			args["notification"] = id[len(id)-6:] // a suffix resolves
		}
		res, err := inv(tt.cmd, args)
		if tt.wantErr != nil {
			if err == nil || !tt.wantErr(err) {
				t.Errorf("%s: err %v", tt.name, err)
			}
			continue
		}
		if err != nil {
			t.Fatalf("%s: %v", tt.name, err)
		}
		if !strings.Contains(res.Message, tt.wantMsg) {
			t.Errorf("%s: message %q, want %q in it", tt.name, res.Message, tt.wantMsg)
		}
		if tt.check != nil {
			tt.check(t, res)
		}
	}
}

// notification.act runs each kind through the verb it maps to, with none of the caller's
// thread or project, and resolves the notification when the action does.
func TestNotificationAct(t *testing.T) {
	ctx := context.Background()
	gui := command.Context{Window: true, ActiveView: "thread", ActiveThreadID: "s-7754a478e649", ActiveProjectID: "web", ActiveWorktreePath: "/w"}
	for _, tt := range []struct {
		name      string
		action    notification.ActionSpec
		source    string
		fail      error
		wantCall  call
		wantState string
		wantErr   func(error) bool
	}{
		{name: "send", action: notification.ActionSpec{Action: notification.Action{Label: "Tell", Kind: notification.KindSend, ThreadID: "s-7754a478e649", Text: "go on"}},
			wantCall: call{name: "thread.send", args: map[string]string{"thread": "s-7754a478e649", "text": "go on"}}, wantState: "resolved"},
		{name: "start in a project", action: notification.ActionSpec{Action: notification.Action{Label: "Fix", Kind: notification.KindStart, Prompt: "fix it", ProjectID: "api"}},
			wantCall: call{name: "thread.new", args: map[string]string{"prompt": "fix it", "project": "api"}}, wantState: "resolved"},
		{name: "start without a project", action: notification.ActionSpec{Action: notification.Action{Label: "Ask", Kind: notification.KindStart, Prompt: "why"}},
			wantCall: call{name: "thread.new", args: map[string]string{"prompt": "why", "no-project": "true"}}, wantState: "resolved"},
		{name: "open does not resolve", action: notification.ActionSpec{Action: notification.Action{Label: "Logs", Kind: notification.KindOpen, URL: "https://ci.example.com/1"}},
			wantCall: call{name: "url.open", args: map[string]string{"url": "https://ci.example.com/1"}}, wantState: "shown"},
		{name: "a failed action leaves it", fail: errors.New("thread is gone"),
			action:   notification.ActionSpec{Action: notification.Action{Label: "Tell", Kind: notification.KindSend, ThreadID: "s-7754a478e649", Text: "go on"}},
			wantCall: call{name: "thread.send", args: map[string]string{"thread": "s-7754a478e649", "text": "go on"}}, wantState: "shown",
			wantErr: func(err error) bool { return strings.Contains(err.Error(), "thread is gone") }},
		{name: "a command action runs the plugin's command", source: "ci",
			action:   notification.ActionSpec{Action: notification.Action{Label: "Retry", Kind: notification.KindCommand, Command: "retry", Args: map[string]string{"build": "7"}}},
			wantCall: call{name: "plugin.ci.retry", args: map[string]string{"build": "7"}}, wantState: "resolved"},
		{name: "the plugins source's command action runs the verb it names", source: notification.SourcePlugins,
			action:   notification.ActionSpec{Action: notification.Action{Label: "Restart", Kind: notification.KindCommand, Command: "plugin.restart", Args: map[string]string{"plugin": "hello"}}, Resolves: new(false)},
			wantCall: call{name: "plugin.restart", args: map[string]string{"plugin": "hello"}}, wantState: "shown"},
		{name: "the github source's Open PR runs pr.open and keeps the card", source: notification.SourceGitHub,
			action: notification.ActionSpec{Action: notification.Action{Label: "Open PR", Kind: notification.KindCommand, Command: "pr.open",
				Args: map[string]string{"repo": "acme/web", "number": "77", "focus": "true"}}, Resolves: new(false)},
			wantCall: call{name: "pr.open", args: map[string]string{"repo": "acme/web", "number": "77", "focus": "true"}}, wantState: "shown"},
		{name: "a github card from before pr commands took --repo still opens its pull request", source: notification.SourceGitHub,
			action: notification.ActionSpec{Action: notification.Action{Label: "Open PR", Kind: notification.KindCommand, Command: "pr.open",
				Args: map[string]string{"repo-slug": "acme/web", "number": "77", "focus": "true"}}, Resolves: new(false)},
			wantCall: call{name: "pr.open", args: map[string]string{"repo": "acme/web", "number": "77", "focus": "true"}}, wantState: "shown"},
		{name: "the github source's Review in new thread runs pr.task with its args and keeps the card", source: notification.SourceGitHub,
			action: notification.ActionSpec{Action: notification.Action{Label: "Review in new thread", Kind: notification.KindCommand, Command: "pr.task",
				Args: map[string]string{"repo": "acme/web", "number": "77", "kind": "review-request", "no-clone": "true"}}, Resolves: new(false)},
			wantCall: call{name: "pr.task", args: map[string]string{"repo": "acme/web", "number": "77", "kind": "review", "clone": "false"}}, wantState: "shown"},
		{name: "the github source's Re-review in same thread runs pr.task into the thread", source: notification.SourceGitHub,
			action: notification.ActionSpec{Action: notification.Action{Label: "Re-review in same thread", Kind: notification.KindCommand, Command: "pr.task",
				Args: map[string]string{"repo": "acme/web", "number": "77", "kind": "review", "thread": "s-1"}}, Resolves: new(false)},
			wantCall: call{name: "pr.task", args: map[string]string{"repo": "acme/web", "number": "77", "kind": "review", "thread": "s-1"}}, wantState: "shown"},
		{name: "a plugin's command action never names a verb", source: "ci",
			action:    notification.ActionSpec{Action: notification.Action{Label: "Restart", Kind: notification.KindCommand, Command: "plugin.restart", Args: map[string]string{"plugin": "hello"}}},
			wantState: "shown", wantErr: func(err error) bool { return errors.Is(err, command.ErrUnknownCommand) }},
		{name: "a command that confirms asks first", source: "ci",
			action:    notification.ActionSpec{Action: notification.Action{Label: "Forget", Kind: notification.KindCommand, Command: "forget", Args: map[string]string{"build": "7"}}},
			wantState: "shown", wantErr: func(err error) bool {
				var ce *command.ConfirmError
				return errors.As(err, &ce) && ce.Message == "Forget build 7?"
			}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r, s, calls := newNotificationRegistry(t, tt.fail)
			res, err := s.Post(ctx, notification.Post{Source: cmpOr(tt.source, notification.SourceCommand), Title: "Hi", Actions: []notification.ActionSpec{tt.action}})
			if err != nil {
				t.Fatal(err)
			}
			id := res.Notification.ID
			out, err := r.Invoke(ctx, gui, "notification.act", map[string]string{"notification": id})
			switch {
			case tt.wantErr != nil:
				if err == nil || !tt.wantErr(err) {
					t.Fatalf("err %v", err)
				}
			case err != nil:
				t.Fatal(err)
			default:
				v := out.JSON.(command.NotificationActed)
				if string(v.Notification.State) != tt.wantState || v.Action.Label != tt.action.Label {
					t.Errorf("act view %+v", v)
				}
				// What ran is what the record says: a card kept from before --repo reads as it runs.
				if tt.wantCall.name != "" && tt.action.Kind == notification.KindCommand {
					got := map[string]string{}
					for _, a := range v.Action.Args {
						got[a.Name] = a.Value
					}
					if !maps.Equal(got, tt.wantCall.args) {
						t.Errorf("record's args %v, ran with %v", got, tt.wantCall.args)
					}
					if listed := v.Notification.Actions[0].Args; len(listed) != len(v.Action.Args) || listed[0] != v.Action.Args[0] {
						t.Errorf("notification's action args %v, want %v", listed, v.Action.Args)
					}
				}
			}
			if tt.wantCall.name == "" {
				if len(*calls) != 0 {
					t.Errorf("ran %v", *calls)
				}
			} else if len(*calls) != 1 || (*calls)[0].name != tt.wantCall.name || !maps.Equal((*calls)[0].args, tt.wantCall.args) {
				t.Errorf("ran %+v, want %+v", *calls, tt.wantCall)
			} else if c := (*calls)[0].uctx; c.ActiveThreadID != "" || c.ActiveProjectID != "" || c.ActiveWorktreePath != "" || c.ActiveView != "thread" {
				t.Errorf("ran with context %+v, want only the view", c)
			}
			if n, _ := s.Get(id); string(n.Status()) != tt.wantState {
				t.Errorf("status %s, want %s", n.Status(), tt.wantState)
			}
		})
	}
	t.Run("a confirmed command action runs", func(t *testing.T) {
		r, s, calls := newNotificationRegistry(t, nil)
		res, err := s.Post(ctx, notification.Post{Source: "ci", Title: "Hi", Actions: []notification.ActionSpec{{Action: notification.Action{
			Label: "Forget", Kind: notification.KindCommand, Command: "forget", Args: map[string]string{"build": "7"}}}}})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := r.Invoke(ctx, gui, "notification.act", map[string]string{"notification": res.Notification.ID}, command.Confirmed(true)); err != nil {
			t.Fatal(err)
		}
		if len(*calls) != 1 || (*calls)[0].name != "plugin.ci.forget" {
			t.Errorf("ran %+v", *calls)
		}
		if n, _ := s.Get(res.Notification.ID); n.State != notification.StateResolved {
			t.Errorf("state %s", n.State)
		}
	})
	t.Run("no such action", func(t *testing.T) {
		r, s, _ := newNotificationRegistry(t, nil)
		res, _ := s.Post(ctx, notification.Post{Source: "command", Title: "Hi"})
		if _, err := r.Invoke(ctx, gui, "notification.act", map[string]string{"notification": res.Notification.ID, "action": "2"}); !errors.Is(err, command.ErrInvalidArgs) {
			t.Errorf("err %v, want an args error", err)
		}
	})
}

func cmpOr(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

func TestNotificationCommandsWithoutStore(t *testing.T) {
	r := command.NewRegistry()
	if err := command.RegisterNotification(r, command.NotificationDeps{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Invoke(context.Background(), command.Context{}, "notification.post", map[string]string{"title": "Hi"}); connect.CodeOf(err) != connect.CodeUnimplemented {
		t.Errorf("post: %v, want Unimplemented", err)
	}
}

// notification.seen marks every shown notification seen, or one by id (a suffix resolves),
// and notification.list reports the seen state and the unseen count.
func TestNotificationSeen(t *testing.T) {
	r, s, _ := newNotificationRegistry(t, nil)
	ctx := context.Background()
	inv := func(name string, args map[string]string) (command.Result, error) {
		return r.Invoke(ctx, inWindow, name, args) // notification.seen is the window's
	}
	var ids []string
	for _, title := range []string{"Build failed", "Deploy waiting", "Review asked"} {
		res, err := inv("notification.post", map[string]string{"title": title})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, res.JSON.(command.NotificationPosted).Notification.ID)
	}
	unseen := func() int {
		k := 0
		for _, n := range s.List(false) {
			if !n.Seen {
				k++
			}
		}
		if snap := s.Snapshot(); k != snap.Unseen {
			t.Errorf("list: %d unseen notifications, unseen count %d", k, snap.Unseen)
		}
		return k
	}
	for _, tt := range []struct {
		name       string
		args       map[string]string
		wantMsg    string
		wantSeen   int
		wantUnseen int
		wantErr    func(error) bool
	}{
		{name: "one by suffix", args: map[string]string{"notification": ids[0][len(ids[0])-6:]}, wantMsg: "marked notification " + ids[0] + " seen", wantSeen: 1, wantUnseen: 2},
		{name: "the same one again", args: map[string]string{"notification": ids[0]}, wantMsg: "notification " + ids[0] + " was seen already", wantUnseen: 2},
		{name: "an unknown one", args: map[string]string{"notification": "n-000000000000"}, wantUnseen: 2,
			wantErr: func(err error) bool { return connect.CodeOf(err) == connect.CodeNotFound }},
		{name: "all", wantMsg: "marked 2 notifications seen", wantSeen: 2},
		{name: "all again", wantMsg: "no unseen notifications"},
	} {
		res, err := inv("notification.seen", tt.args)
		switch {
		case tt.wantErr != nil:
			if err == nil || !tt.wantErr(err) {
				t.Errorf("%s: err %v", tt.name, err)
			}
		case err != nil:
			t.Fatalf("%s: %v", tt.name, err)
		default:
			if res.Message != tt.wantMsg {
				t.Errorf("%s: message %q, want %q", tt.name, res.Message, tt.wantMsg)
			}
			if v := res.JSON.(command.NotificationsSeen); v.Seen != tt.wantSeen {
				t.Errorf("%s: seen %d, want %d", tt.name, v.Seen, tt.wantSeen)
			}
		}
		if got := unseen(); got != tt.wantUnseen {
			t.Errorf("%s: %d unseen after, want %d", tt.name, got, tt.wantUnseen)
		}
	}
	if s.Snapshot().Unseen != 0 {
		t.Errorf("store: %d unseen", s.Snapshot().Unseen)
	}
}

// notification list --all reads every page of the closed ones, as many as the daemon keeps,
// and prints them as one page.
func TestNotificationListAll(t *testing.T) {
	r, _, _ := newNotificationRegistry(t, nil)
	data := commandtest.WithData(r)
	const kept = 1200
	data.AnswerFunc("notification.list", func(raw json.RawMessage) (any, error) {
		var a pageapi.NotificationListArgs
		if err := json.Unmarshal(raw, &a); err != nil {
			return nil, err
		}
		start := 0
		if a.After != "" {
			start, _ = strconv.Atoi(a.After)
		}
		end := min(kept, start+int(a.Closed))
		page := &pageapi.ClosedNotifications{Items: []pageapi.Notification{}, Total: kept, More: end < kept}
		for i := start; i < end; i++ {
			page.Items = append(page.Items, pageapi.Notification{ID: fmt.Sprintf("n-%d", i)})
		}
		if page.More {
			page.Next = strconv.Itoa(end)
		}
		return pageapi.Notifications{Items: []pageapi.Notification{}, Closed: page}, nil
	})
	res, err := r.Invoke(context.Background(), command.Context{}, "notification.list", map[string]string{"all": "true"})
	if err != nil {
		t.Fatal(err)
	}
	got := res.JSON.(pageapi.Notifications).Closed
	if len(got.Items) != kept || got.Items[kept-1].ID != fmt.Sprintf("n-%d", kept-1) || got.More || got.Next != "" || got.Total != kept {
		t.Errorf("--all = %d items, more %t, next %q, total %d", len(got.Items), got.More, got.Next, got.Total)
	}
	var afters []string
	for _, q := range data.Asked() {
		var a pageapi.NotificationListArgs
		_ = json.Unmarshal([]byte(q.ArgsJSON), &a)
		afters = append(afters, a.After)
	}
	if want := []string{"", "500", "1000"}; !slices.Equal(afters, want) {
		t.Errorf("pages read after %q, want %q", afters, want)
	}

	// The cursor is the read's to check; without the app's data, the store's.
	bare, _, _ := newNotificationRegistry(t, nil)
	for _, tt := range []struct {
		args map[string]string
		want string
	}{
		{map[string]string{"all": "true", "closed": "5"}, "without closed and after"},
		{map[string]string{"after": "x"}, "give closed too"},
		{map[string]string{"closed": "501"}, "closed must be 0 to 500"},
		{map[string]string{"closed": "5", "after": "x"}, "after is not the next"},
	} {
		if _, err := bare.Invoke(context.Background(), command.Context{}, "notification.list", tt.args); err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("%v: err = %v, want %q", tt.args, err, tt.want)
		}
	}
}
