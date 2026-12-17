package pageop

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadSnoozeEvents, threadSnoozeEvents{d}) })
}

// threadSnoozeEvents is what a thread can be snoozed until.
type threadSnoozeEvents struct{ Deps }

func (threadSnoozeEvents) Normalize(a *pageapi.ThreadIDArgs) error { return needID(&a.ID) }

func (p threadSnoozeEvents) Read(ctx context.Context, a pageapi.ThreadIDArgs) (out pageapi.SnoozeChoices, err error) {
	res, err := answer(p.Thread.SnoozeEvents(ctx, connect.NewRequest(&v1.SnoozeEventsRequest{Id: a.ID})))
	out = pageapi.SnoozeChoices{PullRequests: []pageapi.SnoozePullRequest{}, Plugins: []pageapi.SnoozePluginEvent{}, RecentPlugins: append([]string{}, res.GetRecentPlugins()...)}
	for _, e := range res.GetPullRequests() {
		out.PullRequests = append(out.PullRequests, pageapi.SnoozePullRequest{Target: e.GetTarget(), Number: e.GetNumber(), Title: e.GetTitle(), Conditions: allClosed[pageapi.ThreadSubscriptionCondition](e.GetConditions())})
	}
	for _, e := range res.GetPlugins() {
		out.Plugins = append(out.Plugins, pageapi.SnoozePluginEvent{Target: e.GetTarget(), Title: e.GetTitle(), PluginName: e.GetPluginName(), Args: nameValues(e.GetArgs())})
	}
	return out, err
}
