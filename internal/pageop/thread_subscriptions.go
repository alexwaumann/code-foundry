package pageop

import (
	"context"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider {
		return plugin.Watched(pageapi.ThreadSubscriptions, threadSubscriptions{d})
	})
}

// threadSubscriptions is what wakes threads. What a thread is snoozed until is not among them
// (snoozeEvent of thread.get).
type threadSubscriptions struct{ Deps }

func (threadSubscriptions) Normalize(a *pageapi.ThreadSubscriptionsArgs) error {
	a.ID = strings.TrimSpace(a.ID)
	return nil
}

func (p threadSubscriptions) Read(ctx context.Context, a pageapi.ThreadSubscriptionsArgs) (out pageapi.ThreadSubscriptionList, err error) {
	res, err := answer(p.Thread.ListSubscriptions(ctx, connect.NewRequest(&v1.ListThreadSubscriptionsRequest{SubscriberThreadId: a.ID})))
	for _, s := range res.GetSubscriptions() {
		out.Subscriptions = append(out.Subscriptions, pageapi.ThreadSubscription{
			ID: s.GetId(), SubscriberID: s.GetSubscriberThreadId(), SubscriberName: s.GetSubscriberName(),
			Target: named[pageapi.ThreadSubscriptionTarget](s.GetTarget()), TargetID: s.GetTargetId(), TargetName: s.GetTargetName(), TargetStatus: s.GetTargetStatus(),
			Condition: named[pageapi.ThreadSubscriptionCondition](s.GetCondition()), Repeat: s.GetRepeat(), Note: s.GetNote(), Args: nameValues(s.GetArgs()),
			CreatedAt: timeOf(s.GetCreatedAt()), FiredCount: int(s.GetFiredCount()), LastFiredAt: timeOf(s.GetLastFiredAt()),
		})
	}
	return out, err
}

// How a target is doing comes from several stores, so it is looked at from time to time, as
// the app does for its own list.
func (p threadSubscriptions) Changes(a pageapi.ThreadSubscriptionsArgs) []plugin.Change {
	return []plugin.Change{
		plugin.On(p.Bus, func(e thread.SubscriptionsChanged) bool { return a.ID == "" || e.SubscriberID == a.ID }),
		plugin.Every(15 * time.Second),
	}
}
