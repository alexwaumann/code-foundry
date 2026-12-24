package commandtest

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
)

// Subscribe echoes the request as subscription "sub-1" (condition unspecified becomes
// settled for a thread, finished for a run, checks_done for a pull request, which is
// kept as given, fired for a plugin, whose args it keeps, and a timer, "at:<UTC>" or
// "every:<interval>"), with its note and Fired, Existed and SubscribeWarnings as set;
// SubscribeErr and SubscribeErrAfter refuse it.
func (s *Thread) Subscribe(_ context.Context, p command.SubscribeThreadParams) (*command.SubscribeThreadResult, error) {
	if err := s.do(p); err != nil {
		return nil, err
	}
	if err := s.SubscribeErr; err != nil {
		return nil, err
	}
	if err := s.SubscribeErrAfter; err != nil && p.AfterOrdinal > 0 {
		return nil, err
	}
	sub := &v1.ThreadSubscription{Id: "sub-1", SubscriberThreadId: p.SubscriberThreadID, Repeat: p.Repeat, Condition: p.Condition,
		Target: v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_THREAD, TargetId: p.TargetThreadID, Note: p.Note}
	if p.TargetRunID != "" {
		sub.Target, sub.TargetId, sub.Repeat = v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_ACTION_RUN, p.TargetRunID, false
		sub.Condition = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_FINISHED
	}
	if pr := p.TargetPullRequest; pr != "" {
		sub.Target, sub.TargetId = v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_PULL_REQUEST, pr
		if sub.Condition == v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_UNSPECIFIED {
			sub.Condition = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_CHECKS_DONE
		}
	}
	if p.TargetPlugin != "" {
		sub.Target, sub.TargetId, sub.Args = v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_PLUGIN, p.TargetPlugin, p.Args
		sub.Condition = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_FIRED
	}
	if at := p.TargetAt; !at.IsZero() {
		sub.Target, sub.TargetId, sub.Repeat = v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_TIMER, "at:"+at.UTC().Format(time.RFC3339), false
		sub.Condition = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_FIRED
	}
	if every := p.TargetEvery; every != 0 {
		sub.Target, sub.TargetId, sub.Repeat = v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_TIMER, "every:"+strings.Replace(strings.Replace(every.String(), "m0s", "m", 1), "h0m", "h", 1), true
		sub.Condition = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_FIRED
	}
	if sub.Condition == v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_UNSPECIFIED {
		sub.Condition = v1.ThreadSubscriptionCondition_THREAD_SUBSCRIPTION_CONDITION_SETTLED
	}
	if s.Fired {
		sub.FiredCount = 1
	}
	return &command.SubscribeThreadResult{Subscription: sub, Fired: s.Fired, Existed: s.Existed, Warnings: s.SubscribeWarnings}, nil
}

// Unsubscribe removes the matching Subscriptions (by id, or subscriber and target) and
// returns them; NOT_FOUND when none matched.
func (s *Thread) Unsubscribe(_ context.Context, p command.UnsubscribeThreadParams) ([]*v1.ThreadSubscription, error) {
	if err := s.do(p); err != nil {
		return nil, err
	}
	if err := s.UnsubscribeErrs[p.SubscriptionID]; err != nil {
		return nil, err
	}
	var out []*v1.ThreadSubscription
	s.Subscriptions = slices.DeleteFunc(s.Subscriptions, func(sub *v1.ThreadSubscription) bool {
		hit := sub.GetId() == p.SubscriptionID || (p.SubscriptionID == "" && sub.GetSubscriberThreadId() == p.SubscriberThreadID &&
			(sub.GetTargetId() == p.TargetThreadID+p.TargetRunID+p.TargetPullRequest+p.TargetPlugin ||
				(p.TargetTimer && sub.GetTarget() == v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_TIMER)))
		if hit {
			out = append(out, sub)
		}
		return hit
	})
	if len(out) == 0 {
		return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("no such subscription"))
	}
	return out, nil
}

// ListThreadSubscriptions is a call of Thread.ListSubscriptions.
type ListThreadSubscriptions struct {
	SubscriberThreadID string
}

// ListSubscriptions returns Subscriptions of the subscriber (all for none).
func (s *Thread) ListSubscriptions(_ context.Context, subscriberThreadID string) ([]*v1.ThreadSubscription, error) {
	if err := s.do(ListThreadSubscriptions{subscriberThreadID}); err != nil {
		return nil, err
	}
	var out []*v1.ThreadSubscription
	for _, sub := range s.Subscriptions {
		if id := subscriberThreadID; id == "" || sub.GetSubscriberThreadId() == id {
			out = append(out, sub)
		}
	}
	return out, nil
}
