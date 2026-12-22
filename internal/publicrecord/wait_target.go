package publicrecord

import (
	"strconv"
	"strings"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// The app keeps what a thread waits for as a kind and one text, whose form depends on the kind:
// a thread's or a run's id, owner/name#123, plugin/event, and at:<time> or every:<duration> of a
// timer. A page gets its parts, so that it need not know those forms.

// subscriptionTarget is what a subscription is to.
func subscriptionTarget(kind v1.ThreadSubscriptionTarget, id string) pageapi.WaitTarget {
	switch k := Named[pageapi.WaitTargetKind](kind); k {
	case "pr":
		return pullRequestTarget(id)
	case "plugin":
		return pluginTarget(id)
	case "timer":
		return timerTarget(id)
	case "action-run":
		return pageapi.WaitTarget{Kind: k, RunID: id}
	default:
		return pageapi.WaitTarget{Kind: k, ThreadID: id}
	}
}

// snoozeTarget is what a thread is snoozed until, which is a plugin's event or a pull request.
func snoozeTarget(kind, id string) pageapi.WaitTarget {
	if kind == "plugin" {
		return pluginTarget(id)
	}
	return pullRequestTarget(id)
}

func pullRequestTarget(id string) pageapi.WaitTarget {
	repo, number, _ := strings.Cut(id, "#")
	n, _ := strconv.ParseInt(number, 10, 32)
	return pageapi.WaitTarget{Kind: "pr", Repo: repo, Number: int32(n)}
}

func pluginTarget(id string) pageapi.WaitTarget {
	plugin, event, _ := strings.Cut(id, "/")
	return pageapi.WaitTarget{Kind: "plugin", Plugin: plugin, Event: event}
}

func timerTarget(id string) pageapi.WaitTarget {
	out := pageapi.WaitTarget{Kind: "timer"}
	switch how, value, _ := strings.Cut(id, ":"); how {
	case "at":
		out.At, _ = time.Parse(time.RFC3339Nano, value)
	case "every":
		out.Every = value
	}
	return out
}
