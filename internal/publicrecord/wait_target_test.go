package publicrecord

import (
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The app's texts are what is on the disk of every user, so each has to be read.
func TestSubscriptionTargets(t *testing.T) {
	at := time.Date(2026, 12, 14, 9, 30, 0, 120e6, time.UTC)
	for _, c := range []struct {
		kind v1.ThreadSubscriptionTarget
		id   string
		want pageapi.WaitTarget
	}{
		{v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_THREAD, "s-1", pageapi.WaitTarget{Kind: "thread", ThreadID: "s-1"}},
		{v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_ACTION_RUN, "run-1", pageapi.WaitTarget{Kind: "action-run", RunID: "run-1"}},
		{v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_PULL_REQUEST, "acme/web#812", pageapi.WaitTarget{Kind: "pr", Repo: "acme/web", Number: 812}},
		{v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_PLUGIN, "ci/deploy", pageapi.WaitTarget{Kind: "plugin", Plugin: "ci", Event: "deploy"}},
		{v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_TIMER, "at:2026-12-14T09:30:00.120Z", pageapi.WaitTarget{Kind: "timer", At: at}},
		{v1.ThreadSubscriptionTarget_THREAD_SUBSCRIPTION_TARGET_TIMER, "every:1h30m", pageapi.WaitTarget{Kind: "timer", Every: "1h30m"}},
	} {
		if got := subscriptionTarget(c.kind, c.id); got != c.want {
			t.Errorf("%s %s: %+v, want %+v", c.kind, c.id, got, c.want)
		}
	}
}
