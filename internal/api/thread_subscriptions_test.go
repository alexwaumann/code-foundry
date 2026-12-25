package api

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func TestThreadSubscriptions(t *testing.T) {
	fake, h, _ := newThreadServer(t)
	ctx := context.Background()
	fake.Put(thread.Thread{ID: "s-p", Name: "Parent", State: thread.StateConnected, Status: thread.StatusBusy, StatusReason: "working"})
	fake.Put(thread.Thread{ID: "s-c", Name: "Child", State: thread.StateConnected, Status: thread.StatusBusy, StatusReason: "working"})
	fake.Put(thread.Thread{ID: "s-d", State: thread.StateConnected, Status: thread.StatusIdle, StatusReason: "at prompt"})

	res, err := h.Subscribe(ctx, command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetThreadID: "s-c",
		Condition: v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_ATTENTION, Repeat: true})
	if err != nil {
		t.Fatal(err)
	}
	s := res.Subscription
	if s.GetSubscriberThreadId() != "s-p" || s.GetTarget() != v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_THREAD ||
		s.GetTargetId() != "s-c" || s.GetCondition() != v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_ATTENTION ||
		!s.GetRepeat() || s.GetCreatedAt() == nil || s.GetLastFiredAt() != nil || res.Fired {
		t.Errorf("Subscribe = %v", res)
	}
	// Unspecified is settled; an idle target fires at once.
	res, err = h.Subscribe(ctx, command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetThreadID: "s-d"})
	if err != nil || !res.Fired || res.Subscription.GetCondition() != v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_SETTLED ||
		res.Subscription.GetFiredCount() != 1 || res.Subscription.GetLastFiredAt() == nil {
		t.Errorf("Subscribe settled = %v, %v", res, err)
	}
	res, err = h.Subscribe(ctx, command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetRunID: "r-1"})
	if err != nil || res.Subscription.GetTarget() != v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_ACTION_RUN ||
		res.Subscription.GetCondition() != v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_FINISHED {
		t.Errorf("Subscribe run = %v, %v", res, err)
	}

	for _, tt := range []struct {
		req  command.SubscribeThreadParams
		code connect.Code
	}{
		{command.SubscribeThreadParams{SubscriberThreadID: "s-c", TargetThreadID: "s-p"}, connect.CodeFailedPrecondition},
		{command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetThreadID: "s-p"}, connect.CodeFailedPrecondition},
		{command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetThreadID: "s-nope"}, connect.CodeNotFound},
		{command.SubscribeThreadParams{SubscriberThreadID: "s-p"}, connect.CodeInvalidArgument},
	} {
		if _, err := h.Subscribe(ctx, tt.req); connect.CodeOf(err) != tt.code {
			t.Errorf("Subscribe(%v) = %v, want %s", tt.req, err, tt.code)
		}
	}

	list, err := h.ListSubscriptions(ctx, "s-p")
	if err != nil {
		t.Fatal(err)
	}
	var targets []string
	for _, s := range list {
		targets = append(targets, s.GetTargetId()+":"+s.GetTargetName())
	}
	if !slices.Equal(targets, []string{"s-c:Child", "r-1:"}) || list[0].GetSubscriberName() != "Parent" {
		t.Errorf("listed = %v", list)
	}

	gone, err := h.Unsubscribe(ctx, command.UnsubscribeThreadParams{SubscriberThreadID: "s-p", TargetRunID: "r-1"})
	if err != nil || len(gone) != 1 {
		t.Errorf("Unsubscribe = %v, %v", gone, err)
	}
	if _, err := h.Unsubscribe(ctx, command.UnsubscribeThreadParams{SubscriptionID: "sub-nope"}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("Unsubscribe unknown = %v", err)
	}
	if _, err := h.Create(ctx, command.CreateThreadParams{ProjectID: "r1", CreatedBy: "s-p", Notify: true}); err != nil {
		t.Fatal(err)
	}
	if calls := fake.Calls(); !slices.ContainsFunc(calls, func(c string) bool { return c == "Create r1    created-by=s-p notify" }) {
		t.Errorf("calls = %q", calls)
	}
	// A --notify subscription ends with its thread's finish: its args say so; Ember's
	// workers (notify_repeat) keep today's.
	if _, err := h.Create(ctx, command.CreateThreadParams{ProjectID: "r1", CreatedBy: "s-p", Notify: true, NotifyRepeat: true}); err != nil {
		t.Fatal(err)
	}
	list, err = h.ListSubscriptions(ctx, "s-p")
	if err != nil {
		t.Fatal(err)
	}
	var until []string
	for _, s := range list[1:] {
		until = append(until, s.GetArgs()["until"])
	}
	if !slices.Equal(until, []string{"finished", ""}) {
		t.Errorf("until = %q", until)
	}
	if calls := fake.Calls(); !slices.Contains(calls, "Create r1    created-by=s-p notify notify-repeat") {
		t.Errorf("calls = %q", calls)
	}
}

// A send's reply mark reaches the store; UNSPECIFIED is none given, which the store
// refuses from another thread.
func TestSendReplyMark(t *testing.T) {
	fake, h, _ := newThreadServer(t)
	fake.Put(thread.Thread{ID: "s-c", State: thread.StateConnected})
	for _, m := range []v1.ReplyMark{v1.ReplyMark_REPLY_MARK_WANTED, v1.ReplyMark_REPLY_MARK_NONE} {
		if _, err := h.Send(context.Background(), command.SendThreadMessageParams{ThreadID: "s-c", Text: "x", ByThreadID: "s-p", Reply: m}); err != nil {
			t.Fatal(err)
		}
	}
	if calls := fake.Calls(); !slices.Equal(calls[len(calls)-2:], []string{"Send s-c x reply=wanted", "Send s-c x reply=none"}) {
		t.Errorf("calls = %q", calls)
	}
	_, err := h.Send(context.Background(), command.SendThreadMessageParams{ThreadID: "s-c", Text: "x", ByThreadID: "s-p"})
	if connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("unmarked: err = %v", err)
	}
}

// A send's no_notify reaches the store (thread send --notify=false, --wait).
func TestSendNoNotify(t *testing.T) {
	fake, h, _ := newThreadServer(t)
	fake.Put(thread.Thread{ID: "s-c", State: thread.StateConnected})
	for _, no := range []bool{false, true} {
		if _, err := h.Send(context.Background(), command.SendThreadMessageParams{ThreadID: "s-c", Text: "more", ByThreadID: "s-p", NoNotify: no,
			Reply: v1.ReplyMark_REPLY_MARK_WANTED}); err != nil {
			t.Fatal(err)
		}
	}
	if calls := fake.Calls(); !slices.Equal(calls[len(calls)-2:], []string{"Send s-c more reply=wanted", "Send s-c more no-notify reply=wanted"}) {
		t.Errorf("calls = %q", calls)
	}
}

func TestUserMessageOrigin(t *testing.T) {
	fake, h, _ := newThreadServer(t)
	fake.Put(thread.Thread{ID: "s-1", State: thread.StateConnected})
	at := time.Date(2026, 10, 17, 9, 0, 0, 0, time.UTC)
	fake.PutItems("s-1",
		thread.Item{ID: "u1", Kind: thread.KindUserMessage, Text: "hi", CreatedAt: at},
		thread.Item{ID: "u2", Kind: thread.KindUserMessage, Text: "[code-foundry wake] Thread s-2 is idle.\n```json\n{}\n```",
			Origin: thread.OriginWake, WakeTitle: "Thread s-2 is idle.", WakeJSON: "{}", CreatedAt: at})
	res, err := h.ListItems(context.Background(), connect.NewRequest(&v1.ListThreadItemsRequest{ThreadId: "s-1"}))
	if err != nil {
		t.Fatal(err)
	}
	items := res.Msg.GetSnapshot().GetItems()
	if len(items) != 2 {
		t.Fatalf("items = %v", items)
	}
	if u := items[0].GetUserMessage(); u.GetOrigin() != v1.MessageOrigin_MESSAGE_ORIGIN_USER || u.GetWakeTitle() != "" {
		t.Errorf("user = %v", u)
	}
	if w := items[1].GetUserMessage(); w.GetOrigin() != v1.MessageOrigin_MESSAGE_ORIGIN_WAKE || w.GetWakeTitle() != "Thread s-2 is idle." || w.GetWakeJson() != "{}" {
		t.Errorf("wake = %v", w)
	}
}

func TestSubscribeWarnings(t *testing.T) {
	fake, h, _ := newThreadServer(t)
	fake.Put(thread.Thread{ID: "s-p", State: thread.StateConnected})
	fake.SubscribeWarnings = []string{"not polled yet"}
	res, err := h.Subscribe(context.Background(), command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetPullRequest: "acme/web#7"})
	if err != nil || !slices.Equal(res.Warnings, fake.SubscribeWarnings) {
		t.Errorf("Subscribe = %v, %v", res, err)
	}
}

func TestThreadSubscriptionsPullRequest(t *testing.T) {
	fake, h, _ := newThreadServer(t)
	ctx := context.Background()
	fake.Put(thread.Thread{ID: "s-p", Name: "Parent", State: thread.StateConnected, Status: thread.StatusBusy, StatusReason: "working"})
	res, err := h.Subscribe(ctx, command.SubscribeThreadParams{SubscriberThreadID: "s-p",
		TargetPullRequest: "https://github.com/Acme/web/pull/7", Repeat: true})
	if err != nil {
		t.Fatal(err)
	}
	s := res.Subscription
	if s.GetTarget() != v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_PULL_REQUEST || s.GetTargetId() != "acme/web#7" ||
		s.GetCondition() != v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_CHECKS_DONE || !s.GetRepeat() {
		t.Errorf("Subscribe = %v", res)
	}
	// Every pull request condition maps both ways.
	for v, cond := range subscriptionConditions {
		if !slices.Contains(thread.PullRequestConditions, cond) {
			continue
		}
		res, err := h.Subscribe(ctx, command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetPullRequest: "acme/web#8", Condition: v})
		if err != nil || res.Subscription.GetCondition() != v {
			t.Errorf("Subscribe %s = %v, %v", v, res, err)
		}
	}
	if _, err := h.Subscribe(ctx, command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetPullRequest: "acme/web#7",
		Condition: v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_SETTLED}); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("settled on a pull request = %v", err)
	}
	if _, err := h.Subscribe(ctx, command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetPullRequest: "acme"}); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("a bad pull request = %v", err)
	}
	gone, err := h.Unsubscribe(ctx, command.UnsubscribeThreadParams{SubscriberThreadID: "s-p", TargetPullRequest: "acme/web#7"})
	if err != nil || len(gone) != 1 || gone[0].GetTargetId() != "acme/web#7" {
		t.Errorf("Unsubscribe = %v, %v", gone, err)
	}
}

func TestThreadSubscriptionsTimer(t *testing.T) {
	fake, h, _ := newThreadServer(t)
	ctx := context.Background()
	fake.Put(thread.Thread{ID: "s-p", Name: "Parent", State: thread.StateDisconnected, Status: thread.StatusIdle})
	res, err := h.Subscribe(ctx, command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetEvery: 30 * time.Minute,
		Note: "check the\ndeploy"})
	if err != nil {
		t.Fatal(err)
	}
	if s := res.Subscription; s.GetTarget() != v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_TIMER || s.GetTargetId() != "every:30m" ||
		s.GetCondition() != v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_FIRED || !s.GetRepeat() || s.GetNote() != "check the deploy" {
		t.Errorf("Subscribe every = %v", res)
	}
	if _, err := h.Subscribe(ctx, command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetEvery: time.Hour,
		Note: strings.Repeat("x", 201)}); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("a long note = %v", err)
	}
	if list, err := h.ListSubscriptions(ctx, "s-p"); err != nil ||
		len(list) != 1 || list[0].GetNote() != "check the deploy" {
		t.Errorf("listed = %v, %v", list, err)
	}
	at := time.Date(2099, 1, 2, 3, 4, 5, 0, time.UTC)
	res, err = h.Subscribe(ctx, command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetAt: at})
	if err != nil || res.Subscription.GetTargetId() != "at:2099-01-02T03:04:05.000Z" || res.Subscription.GetRepeat() {
		t.Errorf("Subscribe at = %v, %v", res, err)
	}
	if _, err := h.Subscribe(ctx, command.SubscribeThreadParams{SubscriberThreadID: "s-p", TargetEvery: time.Second}); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Errorf("every second = %v", err)
	}
	gone, err := h.Unsubscribe(ctx, command.UnsubscribeThreadParams{SubscriberThreadID: "s-p", TargetTimer: true})
	if err != nil || len(gone) != 2 {
		t.Errorf("Unsubscribe timers = %v, %v", gone, err)
	}
	if !slices.Contains(fake.Calls(), "Unsubscribe s-p timer") {
		t.Errorf("calls = %q", fake.Calls())
	}
}
