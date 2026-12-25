package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// The store's warnings reach the result: the CLI prints them, --json carries them, and
// every other caller of the command gets them with the response.
func TestThreadSubscribeWarnings(t *testing.T) {
	const warning = "pull request acme/web#7 has not been polled yet"
	reg := command.NewRegistry()
	b := &commandtest.Thread{SubscribeWarnings: []string{warning}}
	if err := command.RegisterThread(reg, b); err != nil {
		t.Fatal(err)
	}
	if err := command.RegisterThreadLifecycle(reg, b, &commandtest.Emitter{Delivered: 1, OpenWindows: 1}); err != nil {
		t.Fatal(err)
	}
	res, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s-me"}, "thread.subscribe", map[string]string{"repo": "acme/web", "number": "7"})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(res.Warnings, []string{warning}) {
		t.Errorf("warnings = %q", res.Warnings)
	}
	if got, err := res.EncodeJSON(); err != nil || !strings.Contains(got, warning) {
		t.Errorf("JSON = %s, %v", got, err)
	}
}

func TestThreadSubscriptionCommands(t *testing.T) {
	const (
		settled   = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_SETTLED
		idle      = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_IDLE
		attention = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_ATTENTION
		finished  = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_FINISHED
		review    = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_REVIEW
		checks    = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_CHECKS_DONE
		fired     = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_FIRED
		unset     = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_UNSPECIFIED
		auto      = v1.PermissionMode_PERMISSION_MODE_AUTO
	)
	inThread := command.Context{ActiveThreadID: "s-me"}
	listed := []*v1.ThreadSubscription{
		{Id: "sub-1", SubscriberThreadId: "s-me", SubscriberName: "Foreman", Target: v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_THREAD,
			TargetId: "s-c", TargetName: "Child", Condition: settled, Repeat: true, FiredCount: 2,
			LastFiredAt: timestamppb.New(time.Date(2026, 10, 17, 9, 30, 5, 0, time.Local)), TargetStatus: "needs attention (finished)"},
		{Id: "sub-2", SubscriberThreadId: "s-me", Target: v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_ACTION_RUN,
			TargetId: "r-1", TargetName: "Test", Condition: finished, TargetStatus: "running"},
		{Id: "sub-3", SubscriberThreadId: "s-other", Target: v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_THREAD,
			TargetId: "s-me", Condition: attention, TargetStatus: "busy (working)"},
		{Id: "sub-4", SubscriberThreadId: "s-me", Target: v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_PULL_REQUEST,
			TargetId: "acme/web#7", TargetName: "acme/web#7 Retry", Condition: review, Repeat: true, TargetStatus: "open · checks pending (2/4)"},
		{Id: "sub-5", SubscriberThreadId: "s-other", Target: v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_PLUGIN,
			TargetId: "hello/tick", TargetName: "Hello: Tick", Condition: fired, Args: map[string]string{"every": "2s", "a": "b"}, TargetStatus: "running"},
		{Id: "sub-6", SubscriberThreadId: "s-timed", Target: v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_TIMER,
			TargetId: "every:30m", TargetName: "every 30m", Condition: fired, Repeat: true, FiredCount: 1, TargetStatus: "next 10:30 CDT"},
		{Id: "sub-7", SubscriberThreadId: "s-timed", Target: v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_TIMER,
			TargetId: "at:2026-10-20T19:00:00.000Z", TargetName: "at 14:00 CDT", Condition: fired, TargetStatus: "next 14:00 CDT",
			Note: "remind the user to review the PWA branch (t-aa39dec3)"},
		{Id: "sub-8", SubscriberThreadId: "s-lead", Target: v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_THREAD,
			TargetId: "s-k", TargetName: "Kid", Condition: settled, Repeat: true, Args: map[string]string{"until": "finished", "group": "g"},
			TargetStatus: "busy (working)"},
	}
	// Times print local, as the store's listing and the wake say them (e13-5).
	sevenPM := thread.ClockTime(time.Date(2026, 10, 20, 19, 0, 0, 0, time.UTC), time.Now())
	at2099 := thread.ClockTime(time.Date(2099, 10, 20, 19, 0, 0, 0, time.UTC), time.Now())
	tests := []struct {
		name           string
		cmd            string
		ctx            command.Context
		args           map[string]string
		fired, existed bool
		wantErr        error
		wantCode       connect.Code
		wantMsg        string
		wantReqs       []any
		wantJSON       string // the --json answer, spaces removed
	}{
		{name: "subscribe the context thread", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"target": "s-c", "repeat": "true"},
			wantMsg:  "subscribed sub-1: s-me wakes when thread s-c is settled (repeat)" + waitHint("s-me"),
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me", TargetThreadID: "s-c", Repeat: true}}},
		{name: "subscribe until attention", cmd: "thread.subscribe", args: map[string]string{"thread": "s-p", "target": "s-c", "until": "attention"},
			wantMsg:  "subscribed sub-1: s-p wakes when thread s-c needs attention (once)" + waitHint("s-p"),
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetThreadID: "s-c", Condition: attention}}},
		{name: "a one-shot that fired at once", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"target": "s-c", "until": "idle"}, fired: true,
			wantMsg:  "woke s-me at once: thread s-c already met the condition (idle); the one-shot subscription sub-1 is done",
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me", TargetThreadID: "s-c", Condition: idle}}},
		{name: "a repeat that fired at once", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"target": "s-c", "repeat": "true"}, fired: true,
			wantMsg: "subscribed sub-1: s-me wakes when thread s-c is settled (repeat); woke it at once: the target already met the condition" + waitHint("s-me")},
		{name: "already subscribed", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"target": "s-c"}, existed: true,
			wantMsg: "already subscribed sub-1: s-me wakes when thread s-c is settled (once)"},
		{name: "subscribe to a run", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"run": "r-1"},
			wantMsg:  "subscribed sub-1: s-me wakes when run r-1 finishes (once)" + waitHint("s-me"),
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me", TargetRunID: "r-1"}}},
		{name: "subscribe to a pull request", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"repo": "acme/web", "number": "7"},
			wantMsg:  "subscribed sub-1: s-me wakes when pr acme/web#7 finishes its checks (once)" + waitHint("s-me"),
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me", TargetPullRequest: "acme/web#7"}},
			wantJSON: `{"subscription":{"id":"sub-1","subscriberThreadId":"s-me","target":{"kind":"pr","repo":"acme/web","number":7},` +
				`"condition":"checks-done","args":[],"firedCount":0},"fired":false,"existed":false,"warnings":[]}`},
		{name: "a pull request's reviews", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"repo": "acme/web", "number": "7", "until": "review", "repeat": "true"},
			wantMsg:  "subscribed sub-1: s-me wakes when pr acme/web#7 gets a review (repeat)" + waitHint("s-me"),
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me", TargetPullRequest: "acme/web#7", Condition: review, Repeat: true}}},
		{name: "a pull request merged at once", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"repo": "acme/web", "number": "7", "until": "merged"}, fired: true,
			wantMsg: "woke s-me at once: pr acme/web#7 already met the condition (merged); the one-shot subscription sub-1 is done"},
		{name: "a pull request until settled", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"repo": "acme/web", "number": "7", "until": "settled"}, wantErr: command.ErrInvalidArgs},
		{name: "a thread until checks-done", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"target": "s-c", "until": "checks-done"}, wantErr: command.ErrInvalidArgs},
		{name: "a run until merged", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"run": "r-1", "until": "merged"}, wantErr: command.ErrInvalidArgs},
		{name: "a run and a pull request", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"run": "r-1", "repo": "acme/web", "number": "7"}, wantErr: command.ErrInvalidArgs},
		{name: "a run until finished", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"run": "r-1", "until": "finished"},
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me", TargetRunID: "r-1", Condition: finished}}},
		{name: "a run until idle", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"run": "r-1", "until": "idle"}, wantErr: command.ErrInvalidArgs},
		{name: "a thread until finished", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"target": "s-c", "until": "finished"}, wantErr: command.ErrInvalidArgs},
		{name: "no target", cmd: "thread.subscribe", ctx: inThread, wantErr: command.ErrInvalidArgs},
		{name: "two targets", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"target": "s-c", "run": "r-1"}, wantErr: command.ErrInvalidArgs},
		{name: "no subscriber", cmd: "thread.subscribe", args: map[string]string{"target": "s-c"}, wantErr: command.ErrInvalidArgs},
		{name: "subscribe to a plugin's wake source", cmd: "thread.subscribe", ctx: inThread,
			args:     map[string]string{"plugin": "hello/tick", "arg": "every=2s\n\n pr = a/b#1 ", "repeat": "true"},
			wantMsg:  "subscribed sub-1: s-me wakes when plugin hello/tick fires (every=2s pr=a/b#1) (repeat)" + waitHint("s-me"),
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me", TargetPlugin: "hello/tick", Args: map[string]string{"every": "2s", "pr": "a/b#1"}, Condition: unset, Repeat: true}}},
		{name: "a plugin without args", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"plugin": "hello/tick"},
			wantMsg:  "subscribed sub-1: s-me wakes when plugin hello/tick fires (once)" + waitHint("s-me"),
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me", TargetPlugin: "hello/tick", Condition: unset}}},
		{name: "an arg value with =", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"plugin": "x/y", "arg": "q=a=b"},
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me", TargetPlugin: "x/y", Args: map[string]string{"q": "a=b"}, Condition: unset}}},
		{name: "an arg without =", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"plugin": "hello/tick", "arg": "every"}, wantErr: command.ErrInvalidArgs},
		{name: "an arg twice", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"plugin": "hello/tick", "arg": "every=1s\nevery=2s"}, wantErr: command.ErrInvalidArgs},
		{name: "args without a plugin", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"target": "s-c", "arg": "every=1s"}, wantErr: command.ErrInvalidArgs},
		{name: "a plugin until idle", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"plugin": "hello/tick", "until": "idle"}, wantErr: command.ErrInvalidArgs},
		{name: "a plugin and a thread", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"plugin": "hello/tick", "target": "s-c"}, wantErr: command.ErrInvalidArgs},
		{name: "a timer every 30m", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"every": "30m"},
			wantMsg:  "subscribed sub-1: s-me wakes every 30m (repeat)" + waitHint("s-me"),
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me", TargetEvery: 30 * time.Minute, Condition: unset}}},
		{name: "a timer at a time", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"at": "2099-10-20T14:00:00-05:00"},
			wantMsg: "subscribed sub-1: s-me wakes at " + at2099 + " (once)" + waitHint("s-me"),
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me",
				TargetAt: time.Date(2099, 10, 20, 19, 0, 0, 0, time.UTC), Condition: unset}}},
		{name: "a timer in two hours", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"at": "2h"}},
		{name: "a timer with a note", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"every": "2m", "note": "ping the user (t-aa39dec3)"},
			wantMsg:  "subscribed sub-1: s-me wakes every 2m (repeat) · ping the user (t-aa39dec3)" + waitHint("s-me"),
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me", TargetEvery: 2 * time.Minute, Condition: unset, Note: "ping the user (t-aa39dec3)"}}},
		{name: "a note too long", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"every": "2m", "note": strings.Repeat("x", 201)}, wantErr: command.ErrInvalidArgs},
		{name: "a timer until settled", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"every": "1h", "until": "settled"},
			wantReqs: []any{command.SubscribeThreadParams{SubscriberThreadID: "s-me", TargetEvery: time.Hour, Condition: unset}}},
		{name: "a timer under a minute", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"every": "30s"}, wantErr: command.ErrInvalidArgs},
		{name: "a timer at nonsense", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"at": "tomorrow"}, wantErr: command.ErrInvalidArgs},
		{name: "a timer at a past duration", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"at": "-5m"}, wantErr: command.ErrInvalidArgs},
		{name: "a timer at and every", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"at": "5m", "every": "5m"}, wantErr: command.ErrInvalidArgs},
		{name: "a timer and a thread", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"every": "5m", "target": "s-c"}, wantErr: command.ErrInvalidArgs},
		{name: "a timer until idle", cmd: "thread.subscribe", ctx: inThread, args: map[string]string{"every": "5m", "until": "idle"}, wantErr: command.ErrInvalidArgs},

		{name: "unsubscribe by id", cmd: "thread.unsubscribe", args: map[string]string{"subscription": "sub-2"},
			wantMsg:  "removed sub-2: s-me wakes when run r-1 finishes (once)",
			wantReqs: []any{command.UnsubscribeThreadParams{SubscriptionID: "sub-2"}}},
		{name: "unsubscribe from a thread", cmd: "thread.unsubscribe", ctx: inThread, args: map[string]string{"target": "s-c"},
			wantMsg:  "removed sub-1: s-me wakes when thread s-c is settled (repeat)",
			wantReqs: []any{command.UnsubscribeThreadParams{SubscriberThreadID: "s-me", TargetThreadID: "s-c"}}},
		{name: "unsubscribe from a pull request", cmd: "thread.unsubscribe", ctx: inThread, args: map[string]string{"repo": "acme/web", "number": "7"},
			wantMsg:  "removed sub-4: s-me wakes when pr acme/web#7 gets a review (repeat)",
			wantReqs: []any{command.UnsubscribeThreadParams{SubscriberThreadID: "s-me", TargetPullRequest: "acme/web#7"}},
			wantJSON: `{"removed":[{"id":"sub-4","subscriberThreadId":"s-me","target":{"kind":"pr","repo":"acme/web","number":7},` +
				`"targetName":"acme/web#7Retry","targetStatus":"open·checkspending(2/4)","condition":"review","repeat":true,"args":[],"firedCount":0}],"failed":[],"stoppedShells":[]}`},
		{name: "unsubscribe from a plugin's wake source", cmd: "thread.unsubscribe", args: map[string]string{"thread": "s-other", "plugin": "hello/tick"},
			wantMsg:  "removed sub-5: s-other wakes when plugin hello/tick fires (a=b every=2s) (once)",
			wantReqs: []any{command.UnsubscribeThreadParams{SubscriberThreadID: "s-other", TargetPlugin: "hello/tick"}}},
		{name: "unsubscribe the timers", cmd: "thread.unsubscribe", args: map[string]string{"thread": "s-timed", "timers": "true"},
			wantMsg: "removed sub-6: s-timed wakes every 30m (repeat)\nremoved sub-7: s-timed wakes at " + sevenPM +
				" (once) · remind the user to review the PWA branch (t-aa39dec3)",
			wantReqs: []any{command.UnsubscribeThreadParams{SubscriberThreadID: "s-timed", TargetTimer: true}}},
		{name: "unsubscribe timers and a thread", cmd: "thread.unsubscribe", ctx: inThread, args: map[string]string{"timers": "true", "target": "s-c"}, wantErr: command.ErrInvalidArgs},
		{name: "unsubscribe nothing", cmd: "thread.unsubscribe", ctx: inThread, wantErr: command.ErrInvalidArgs},
		{name: "unsubscribe an id and a pull request", cmd: "thread.unsubscribe", ctx: inThread, args: map[string]string{"subscription": "sub-4", "repo": "acme/web", "number": "7"}, wantErr: command.ErrInvalidArgs},
		{name: "unsubscribe both", cmd: "thread.unsubscribe", ctx: inThread, args: map[string]string{"subscription": "sub-1", "target": "s-c"}, wantErr: command.ErrInvalidArgs},
		{name: "unsubscribe a target without a thread", cmd: "thread.unsubscribe", args: map[string]string{"target": "s-c"}, wantErr: command.ErrInvalidArgs},
		{name: "unsubscribe unknown", cmd: "thread.unsubscribe", args: map[string]string{"subscription": "sub-9"}, wantCode: connect.CodeNotFound},

		{name: "list the context thread's", cmd: "thread.subscriptions", ctx: inThread,
			wantMsg: "ID     SUBSCRIBER      TARGET               UNTIL     REPEAT  FIRED  LAST FIRED           TARGET STATUS\n" +
				"sub-1  s-me (Foreman)  thread s-c (Child)   settled   yes     2      2026-10-17 09:30:05  needs attention (finished)\n" +
				"sub-2  s-me            run r-1 (Test)       finished  no      0      -                    running\n" +
				"sub-4  s-me            pr acme/web#7 Retry  review    yes     0      -                    open · checks pending (2/4)",
			wantReqs: []any{commandtest.ListThreadSubscriptions{SubscriberThreadID: "s-me"}}},
		{name: "list all", cmd: "thread.subscriptions", ctx: inThread, args: map[string]string{"all": "true"},
			wantReqs: []any{commandtest.ListThreadSubscriptions{}}},
		{name: "list a plugin target", cmd: "thread.subscriptions", args: map[string]string{"thread": "s-other"},
			wantMsg: "ID     SUBSCRIBER  TARGET                                        UNTIL      REPEAT  FIRED  LAST FIRED  TARGET STATUS\n" +
				"sub-3  s-other     thread s-me                                   attention  no      0      -           busy (working)\n" +
				"sub-5  s-other     plugin hello/tick a=b every=2s (Hello: Tick)  fired      no      0      -           running"},
		{name: "list timers", cmd: "thread.subscriptions", args: map[string]string{"thread": "s-timed"},
			wantMsg: "ID     SUBSCRIBER  TARGET              UNTIL  REPEAT  FIRED  LAST FIRED  TARGET STATUS   NOTE\n" +
				"sub-6  s-timed     timer every 30m     fired  yes     1      -           next 10:30 CDT\n" +
				"sub-7  s-timed     timer at 14:00 CDT  fired  no      0      -           next 14:00 CDT  remind the user to review the PWA branch (t-aa39dec3)"},
		{name: "list a notify subscription", cmd: "thread.subscriptions", args: map[string]string{"thread": "s-lead"},
			wantMsg: "ID     SUBSCRIBER  TARGET                    UNTIL    REPEAT      FIRED  LAST FIRED  TARGET STATUS\n" +
				"sub-8  s-lead      thread s-k group=g (Kid)  settled  until done  0      -           busy (working)"},
		{name: "list none", cmd: "thread.subscriptions", args: map[string]string{"thread": "s-none"}, wantMsg: "thread s-none has no wake subscriptions"},
		{name: "list needs a thread", cmd: "thread.subscriptions", wantErr: command.ErrInvalidArgs},

		{name: "new with notify", cmd: "thread.new", args: map[string]string{"project": "r1", "created-by": "s-me", "notify": "true"},
			wantMsg:  "created thread s1 in ; s-me is woken when it settles, until the wake that says it finished; s-me's next thread send --reply wanted to it subscribes again",
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto, CreatedBy: "s-me", Notify: true}}},
		{name: "new with notify-repeat", cmd: "thread.new", args: map[string]string{"project": "r1", "created-by": "s-me", "notify": "true", "notify-repeat": "true"},
			wantMsg:  "created thread s1 in ; s-me is woken each time it settles",
			wantReqs: []any{command.CreateThreadParams{ProjectID: "r1", PermissionMode: auto, CreatedBy: "s-me", Notify: true, NotifyRepeat: true}}},
		{name: "notify-repeat needs notify", cmd: "thread.new", args: map[string]string{"project": "r1", "created-by": "s-me", "notify-repeat": "true"},
			wantErr: command.ErrInvalidArgs},
		{name: "send renews a notify by default", cmd: "thread.send", ctx: command.Context{Thread: "s-lead"}, args: map[string]string{"thread": "s-k", "text": "more"},
			wantReqs: []any{command.SendThreadMessageParams{ThreadID: "s-k", Text: "more", ByThreadID: "s-lead"}}},
		{name: "send with notify=false", cmd: "thread.send", ctx: command.Context{Thread: "s-lead"}, args: map[string]string{"thread": "s-k", "text": "more", "notify": "false"},
			wantReqs: []any{command.SendThreadMessageParams{ThreadID: "s-k", Text: "more", ByThreadID: "s-lead", NoNotify: true}}},
		// The sender is the thread whose credential the call has: --context-thread names what
		// is active, and no sender.
		{name: "send that names another active thread is still its own thread's", cmd: "thread.send", ctx: command.Context{Thread: "s-lead", ActiveThreadID: "s-other"},
			args:     map[string]string{"thread": "s-k", "text": "more"},
			wantReqs: []any{command.SendThreadMessageParams{ThreadID: "s-k", Text: "more", ByThreadID: "s-lead"}}},
		{name: "send that says it is a thread, without its credential, is the user's", cmd: "thread.send", ctx: inThread, args: map[string]string{"thread": "s-k", "text": "more"},
			wantReqs: []any{command.SendThreadMessageParams{ThreadID: "s-k", Text: "more"}}},
		{name: "send from a page in the window is its thread's", cmd: "thread.send", ctx: command.Context{Window: true, Origin: command.OriginPage, ActiveThreadID: "s-page"}, args: map[string]string{"thread": "s-k", "text": "more"},
			wantReqs: []any{command.SendThreadMessageParams{ThreadID: "s-k", Text: "more", ByThreadID: "s-page"}}},
		{name: "send from the app is the user's", cmd: "thread.send", ctx: command.Context{ActiveThreadID: "s-k", Window: true, ActiveView: "thread"}, args: map[string]string{"thread": "s-k", "text": "more"},
			wantReqs: []any{command.SendThreadMessageParams{ThreadID: "s-k", Text: "more"}}},
		{name: "notify needs created-by", cmd: "thread.new", ctx: inThread, args: map[string]string{"project": "r1", "notify": "true"}, wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := command.NewRegistry()
			b := &commandtest.Thread{Fired: tt.fired, Existed: tt.existed, Subscriptions: slices.Clone(listed)}
			if err := command.RegisterThread(reg, b); err != nil {
				t.Fatal(err)
			}
			if err := command.RegisterThreadLifecycle(reg, b, &commandtest.Emitter{Delivered: 1, OpenWindows: 1}); err != nil {
				t.Fatal(err)
			}
			res, err := reg.Invoke(context.Background(), tt.ctx, tt.cmd, tt.args)
			switch {
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want code %v", err, tt.wantCode)
				}
				return
			case !errors.Is(err, tt.wantErr):
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if tt.wantErr != nil {
				if got := b.Requests(); len(got) != 0 {
					t.Errorf("requests = %v, want none", got)
				}
				return
			}
			if tt.wantMsg != "" && res.Message != tt.wantMsg {
				t.Errorf("message =\n%s\nwant\n%s", res.Message, tt.wantMsg)
			}
			if tt.wantReqs != nil {
				if got := b.Requests(); !slices.EqualFunc(got, tt.wantReqs, commandtest.Equal) {
					t.Errorf("requests = %v, want %v", got, tt.wantReqs)
				}
			}
			if strings.HasPrefix(tt.cmd, "thread.subscribe") && res.JSON == nil {
				t.Errorf("no JSON")
			}
			if tt.wantJSON != "" {
				got, err := res.EncodeJSON()
				if got = strings.ReplaceAll(got, " ", ""); err != nil || got != tt.wantJSON {
					t.Errorf("JSON =\n%s\nwant\n%s", got, tt.wantJSON)
				}
			}
		})
	}
}

// waitedThread is a thread whose wait is over at once.
type waitedThread struct{ commandtest.Thread }

func (*waitedThread) Wait(_ context.Context, p command.WaitThreadParams) (*command.WaitThreadResult, error) {
	return &command.WaitThreadResult{Thread: &v1.Thread{Id: p.ID}}, nil
}

// thread send --wait waits for the answer itself: it never renews a --notify subscription
// as well (one wake and one wait for the same answer).
func TestThreadSendWaitDoesNotRenewNotify(t *testing.T) {
	reg := command.NewRegistry()
	b := &waitedThread{}
	if err := command.RegisterThread(reg, b); err != nil {
		t.Fatal(err)
	}
	_, _ = reg.Invoke(context.Background(), command.Context{Thread: "s-lead"}, "thread.send",
		map[string]string{"thread": "s-k", "text": "more", "wait": "true", "for": "1s"})
	reqs := b.Requests()
	if len(reqs) == 0 {
		t.Fatal("no requests")
	}
	if send, ok := reqs[0].(command.SendThreadMessageParams); !ok || !send.NoNotify {
		t.Errorf("first request = %v, want a send with no_notify", reqs[0])
	}
}

// waitHint is the line thread.subscribe adds when it added a
// subscription.
func waitHint(id string) string {
	return "\n" + id + " is now waiting and may be out of the user's sight; if they need to look at something meanwhile, run " +
		"code-foundry notification post \"<what to look at>\" --thread " + id + " (it does nothing when the thread is on their screen)."
}

// thread.unsubscribe takes several ids, as one comma-separated word or as several words
// (which the CLI joins by newlines, a repeatable arg's separator): each resolves, and a
// full id must be listed, before any is removed; a removal that fails after that is
// reported beside the others and exits 1. One id keeps the single call and its answer.
func TestThreadUnsubscribeSeveral(t *testing.T) {
	const (
		settled = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_SETTLED
		fired   = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_FIRED
		target  = v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_THREAD
		timer   = v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_TIMER
	)
	listed := []*v1.ThreadSubscription{
		{Id: "sub-aaaa00000001", SubscriberThreadId: "s-me", Target: target, TargetId: "s-c", Condition: settled},
		{Id: "sub-aaaa00000002", SubscriberThreadId: "s-me", Target: timer, TargetId: "every:30m", TargetName: "every 30m", Condition: fired, Repeat: true},
		{Id: "sub-bbbb00000003", SubscriberThreadId: "s-other", Target: target, TargetId: "s-me", Condition: settled},
	}
	const (
		line1 = "removed sub-aaaa00000001: s-me wakes when thread s-c is settled (once)"
		line2 = "removed sub-aaaa00000002: s-me wakes every 30m (repeat)"
		line3 = "removed sub-bbbb00000003: s-other wakes when thread s-me is settled (once)"
		json1 = `{"id":"sub-aaaa00000001","subscriberThreadId":"s-me","target":{"kind":"thread","threadId":"s-c"},` +
			`"condition":"settled","args":[],"firedCount":0}`
		json3 = `{"id":"sub-bbbb00000003","subscriberThreadId":"s-other","target":{"kind":"thread","threadId":"s-me"},` +
			`"condition":"settled","args":[],"firedCount":0}`
	)
	tests := []struct {
		name     string
		ctx      command.Context
		arg      string
		extra    map[string]string
		failOn   map[string]error
		wantErr  error
		wantCode connect.Code
		wantMsg  string
		wantExit int
		wantJSON string   // spaces removed
		wantGone []string // the ids removed (every request after the listings)
	}{
		{name: "one id, as before", arg: "sub-aaaa00000001", wantMsg: line1,
			wantJSON: `{"removed":[` + json1 + `],"failed":[],"stoppedShells":[]}`, wantGone: []string{"sub-aaaa00000001"}},
		{name: "one suffix", arg: "00000001", wantMsg: line1, wantGone: []string{"sub-aaaa00000001"}},
		{name: "a comma list", arg: "sub-aaaa00000001,sub-bbbb00000003", wantMsg: line1 + "\n" + line3,
			wantJSON: `{"removed":[` + json1 + `,` + json3 + `],"failed":[],"stoppedShells":[]}`, wantGone: []string{"sub-aaaa00000001", "sub-bbbb00000003"}},
		{name: "several words", arg: "sub-aaaa00000001\nsub-aaaa00000002\nsub-bbbb00000003", wantMsg: line1 + "\n" + line2 + "\n" + line3,
			wantGone: []string{"sub-aaaa00000001", "sub-aaaa00000002", "sub-bbbb00000003"}},
		{name: "words holding comma lists", arg: "sub-aaaa00000001,sub-aaaa00000002\nsub-bbbb00000003", wantMsg: line1 + "\n" + line2 + "\n" + line3,
			wantGone: []string{"sub-aaaa00000001", "sub-aaaa00000002", "sub-bbbb00000003"}},
		{name: "suffixes", arg: "00000001 , 00000003", wantMsg: line1 + "\n" + line3, wantGone: []string{"sub-aaaa00000001", "sub-bbbb00000003"}},
		{name: "duplicates are removed once", arg: "sub-aaaa00000001\n00000001,sub-aaaa00000001\nsub-bbbb00000003", wantMsg: line1 + "\n" + line3,
			wantGone: []string{"sub-aaaa00000001", "sub-bbbb00000003"}},
		{name: "a duplicate of one id is one id", arg: "sub-aaaa00000001,00000001", wantMsg: line1,
			wantJSON: `{"removed":[` + json1 + `],"failed":[],"stoppedShells":[]}`, wantGone: []string{"sub-aaaa00000001"}},
		{name: "an unknown suffix removes nothing", arg: "sub-aaaa00000001,99999999", wantCode: connect.CodeNotFound},
		{name: "an unknown full id removes nothing", arg: "sub-aaaa00000001\nsub-ffff00000009", wantCode: connect.CodeNotFound},
		{name: "a removal that fails is reported beside the others", arg: "sub-aaaa00000001,sub-aaaa00000002,sub-bbbb00000003",
			failOn:   map[string]error{"sub-aaaa00000002": connect.NewError(connect.CodeNotFound, errors.New("no such subscription"))},
			wantMsg:  line1 + "\n" + line3 + "\nfailed on 1 subscription:\n  sub-aaaa00000002: not_found: no such subscription",
			wantExit: 1, wantGone: []string{"sub-aaaa00000001", "sub-aaaa00000002", "sub-bbbb00000003"},
			wantJSON: `{"removed":[` + json1 + `,` + json3 + `],"failed":[{"id":"sub-aaaa00000002","error":"not_found:nosuchsubscription"}],"stoppedShells":[]}`},
		{name: "several ids and a target", ctx: command.Context{ActiveThreadID: "s-me"}, arg: "sub-aaaa00000001,sub-aaaa00000002",
			extra: map[string]string{"target": "s-c"}, wantErr: command.ErrInvalidArgs},
		{name: "several ids and timers", ctx: command.Context{ActiveThreadID: "s-me"}, arg: "sub-aaaa00000001\nsub-aaaa00000002",
			extra: map[string]string{"timers": "true"}, wantErr: command.ErrInvalidArgs},
		{name: "one id and a target", ctx: command.Context{ActiveThreadID: "s-me"}, arg: "sub-aaaa00000001",
			extra: map[string]string{"repo": "acme/web", "number": "7"}, wantErr: command.ErrInvalidArgs},
		{name: "only commas", arg: " , ", wantErr: command.ErrInvalidArgs},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reg := command.NewRegistry()
			b := &commandtest.Thread{Subscriptions: slices.Clone(listed), UnsubscribeErrs: tt.failOn}
			if err := command.RegisterThread(reg, b); err != nil {
				t.Fatal(err)
			}
			args := map[string]string{"subscription": tt.arg}
			for k, v := range tt.extra {
				args[k] = v
			}
			res, err := reg.Invoke(context.Background(), tt.ctx, "thread.unsubscribe", args)
			var gone []string
			for _, m := range b.Requests() {
				if u, ok := m.(command.UnsubscribeThreadParams); ok {
					gone = append(gone, u.SubscriptionID)
				}
			}
			switch {
			case tt.wantCode != 0:
				if connect.CodeOf(err) != tt.wantCode {
					t.Fatalf("err = %v, want code %v", err, tt.wantCode)
				}
			case !errors.Is(err, tt.wantErr):
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}
			if !slices.Equal(gone, tt.wantGone) {
				t.Errorf("removed %q, want %q", gone, tt.wantGone)
			}
			if err != nil {
				return
			}
			if res.Message != tt.wantMsg {
				t.Errorf("message =\n%s\nwant\n%s", res.Message, tt.wantMsg)
			}
			if res.ExitCode != tt.wantExit {
				t.Errorf("exit = %d, want %d", res.ExitCode, tt.wantExit)
			}
			if tt.wantJSON != "" {
				got, err := res.EncodeJSON()
				if got = strings.Join(strings.Fields(got), ""); err != nil || got != tt.wantJSON {
					t.Errorf("JSON =\n%s\nwant\n%s", got, tt.wantJSON)
				}
			}
		})
	}
}
