package pageop

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.Watched(pageapi.UsageGet, usageGet{d}) })
}

// usageGet is what one thread, one of its subagents or all threads used, from the buckets
// that the store keeps of each.
type usageGet struct{ Deps }

func (usageGet) Normalize(a *pageapi.UsageGetArgs) error {
	a.Thread = strings.TrimSpace(a.Thread)
	switch {
	case a.All && a.Thread != "":
		return errors.New("all is every thread: leave out thread, or all")
	case a.Agent != "" && a.Thread == "":
		return errors.New("agent is one of a thread: name that with thread")
	}
	for _, day := range []struct{ name, value string }{{"from", a.From}, {"to", a.To}} {
		if day.value == "" {
			continue
		}
		if _, err := time.Parse(time.DateOnly, day.value); err != nil {
			return fmt.Errorf("%s is %q, not a day as YYYY-MM-DD", day.name, day.value)
		}
	}
	if a.From != "" && a.To != "" && a.To < a.From {
		return fmt.Errorf("to (%s) is before from (%s)", a.To, a.From)
	}
	return nil
}

func (p usageGet) Read(_ context.Context, a pageapi.UsageGetArgs) (out pageapi.UsageReport, err error) {
	used, err := p.used(a)
	if err != nil {
		return out, err
	}
	if a.From != "" || a.To != "" {
		used = slices.DeleteFunc(slices.Clone(used), func(b thread.UsageBucket) bool {
			return b.Day == thread.UnknownDay || a.From != "" && b.Day < a.From || a.To != "" && b.Day > a.To
		})
	}
	buckets, cost, unpriced := p.Threads.priced(used)
	out.CostUSD, out.Unpriced = cost, unpriced
	for _, b := range buckets {
		day := b.GetDay()
		if day == thread.UnknownDay {
			day = ""
		}
		out.Buckets = append(out.Buckets, pageapi.UsageBucket{
			Model: b.GetModel(), Tier: b.GetTier(), Speed: b.GetSpeed(), Day: day, Requests: int(b.GetRequests()),
			Input: int(b.GetInput()), Output: int(b.GetOutput()), CacheRead: int(b.GetCacheRead()), CacheWrite5m: int(b.GetCacheWrite_5M()), CacheWrite1h: int(b.GetCacheWrite_1H()),
			CostUSD: b.GetCostUsd(), Unpriced: b.GetUnpriced(), InputCostUSD: b.GetInputCostUsd(), OutputCostUSD: b.GetOutputCostUsd(), CacheReadCostUSD: b.GetCacheReadCostUsd(),
			CacheWrite5mCostUSD: b.GetCacheWrite_5MCostUsd(), CacheWrite1hCostUSD: b.GetCacheWrite_1HCostUsd(), CacheSavingsUSD: b.GetCacheSavingsUsd(),
		})
	}
	slices.SortStableFunc(out.Buckets, func(a, b pageapi.UsageBucket) int {
		return cmp.Or(strings.Compare(a.Day, b.Day), strings.Compare(a.Model, b.Model))
	})
	return out, nil
}

// used are the buckets that a asks for.
func (p usageGet) used(a pageapi.UsageGetArgs) ([]thread.UsageBucket, error) {
	if a.Thread == "" {
		s := p.Threads.Snapshot()
		all := [][]thread.UsageBucket{s.RetiredUsage}
		for _, t := range s.Threads {
			all = append(all, t.Usage)
		}
		return thread.SumUsage(all...), nil
	}
	t, err := p.Threads.thread(a.Thread)
	if err != nil || a.Agent == "" {
		return t.Usage, err
	}
	i := slices.IndexFunc(t.AgentRuns, func(r thread.AgentRun) bool { return r.ID == a.Agent })
	if i < 0 {
		return nil, pageapi.Errorf(pageapi.NotFound, "the thread has no subagent with the id %q", a.Agent)
	}
	return t.AgentRuns[i].Usage, nil
}

func (p usageGet) Changes(a pageapi.UsageGetArgs) []plugin.Change {
	return []plugin.Change{plugin.Paced(time.Second, p.onThread(a.Thread), plugin.On(p.Bus, func(e thread.Event) bool {
		_, removed := e.(thread.RetiredUsage) // what removed threads used, and conversations of the app's agents
		return removed && a.Thread == ""
	}))}
}
