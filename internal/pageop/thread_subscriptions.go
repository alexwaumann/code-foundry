package pageop

import (
	"context"
	"strings"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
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

// Changes are those of the subscriptions, and those of what a subscription says of its threads
// and its target, which are in several stores. Nothing tells of a timer that is due and could not
// wake its thread, nor of midnight, after which a time is written with its day: a look now and
// then finds those.
func (p threadSubscriptions) Changes(a pageapi.ThreadSubscriptionsArgs) []plugin.Change {
	// listed reports whether one of the subscriptions listed is a match.
	listed := func(match func(thread.Subscription) bool) bool {
		return p.Threads.Subscribed(func(s thread.Subscription) bool { return (a.ID == "" || s.SubscriberID == a.ID) && match(s) })
	}
	to := func(kind thread.TargetKind, of func(id string) bool) bool {
		return listed(func(s thread.Subscription) bool { return s.TargetKind == kind && of(s.TargetID) })
	}
	type shown struct {
		name, reason string
		status       thread.Status
		disconnected bool
	}
	return []plugin.Change{
		calm(
			plugin.On(p.Bus, func(e thread.SubscriptionsChanged) bool { return a.ID == "" || e.SubscriberID == a.ID }),
			onThreadFact(p.Deps, "", func(t thread.Thread) shown {
				return shown{t.Name, t.StatusReason, t.Status, t.State == thread.StateDisconnected}
			}, func(id string) bool {
				return id == a.ID || listed(func(s thread.Subscription) bool {
					return s.SubscriberID == id || s.TargetKind == thread.TargetThread && s.TargetID == id
				})
			}),
			plugin.On(p.Bus, func(e action.Event) bool {
				var run string
				switch e := e.(type) {
				case action.RunUpdated:
					run = e.Run.ID
				case action.RunRemoved:
					run = e.ID
				default:
					return false
				}
				return to(thread.TargetActionRun, func(id string) bool { return id == run })
			}),
			// What a pull request shows is what the lists have of it, which change together.
			plugin.On(p.Bus, func(gh.DashboardUpdated) bool {
				return to(thread.TargetPullRequest, func(string) bool { return true })
			}),
			plugin.On(p.Bus, func(e gh.BranchPullRequestsUpdated) bool {
				return to(thread.TargetPullRequest, func(id string) bool { return strings.HasPrefix(id, strings.ToLower(e.Slug)+"#") })
			}),
			plugin.On(p.Bus, func(e plugin.Event) bool {
				return to(thread.TargetPlugin, func(id string) bool {
					name, _, _ := strings.Cut(id, "/")
					return installedChanged(name)(e)
				})
			}),
		),
		plugin.Every(10 * time.Minute),
	}
}
