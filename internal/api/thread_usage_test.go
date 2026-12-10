package api

import (
	"math"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

func near(a, b float64) bool { return math.Abs(a-b) < 1e-9 }

func TestUsageToProto(t *testing.T) {
	opus := thread.UsageBucket{Model: "claude-opus-5-5", Day: "2026-10-09", Requests: 2,
		Input: 1_000_000, Output: 1_000_000, CacheRead: 1_000_000, CacheWrite5m: 1_000_000, CacheWrite1h: 1_000_000}
	haikuLong := thread.UsageBucket{Model: "claude-haiku-5-5", Tier: "long", Day: "2026-10-09", Requests: 1, Input: 1_000_000}
	unknown := thread.UsageBucket{Model: "claude-next-1", Day: "2026-10-10", Requests: 1, Input: 5}
	tests := []struct {
		name     string
		in       []thread.UsageBucket
		cost     float64
		unpriced bool
	}{
		{name: "none"},
		{name: "priced", in: []thread.UsageBucket{opus, haikuLong}, cost: 4 + 20 + 0.2 + 5 + 8 + 0.5},
		{name: "an unpriced bucket adds nothing and flags the thread", in: []thread.UsageBucket{opus, unknown},
			cost: 4 + 20 + 0.2 + 5 + 8, unpriced: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			out, cost, unpriced := usageToProto(tt.in)
			if len(out) != len(tt.in) || !near(cost, tt.cost) || unpriced != tt.unpriced {
				t.Fatalf("usageToProto = %d buckets, %v, %v; want %d, %v, %v", len(out), cost, unpriced, len(tt.in), tt.cost, tt.unpriced)
			}
			for i, p := range out {
				b := tt.in[i]
				if p.GetModel() != b.Model || p.GetTier() != b.Tier || p.GetDay() != b.Day || p.GetRequests() != b.Requests ||
					p.GetInput() != b.Input || p.GetCacheWrite_5M() != b.CacheWrite5m || p.GetCacheWrite_1H() != b.CacheWrite1h {
					t.Errorf("bucket %d = %v; want %+v", i, p, b)
				}
				if p.GetUnpriced() != (b.Model == unknown.Model) || (p.GetUnpriced() && p.GetCostUsd() != 0) {
					t.Errorf("bucket %d priced = %v, %v", i, p.GetCostUsd(), p.GetUnpriced())
				}
				kinds := p.GetInputCostUsd() + p.GetOutputCostUsd() + p.GetCacheReadCostUsd() + p.GetCacheWrite_5MCostUsd() + p.GetCacheWrite_1HCostUsd()
				if !near(kinds, p.GetCostUsd()) {
					t.Errorf("bucket %d per-kind costs sum to %v; cost %v", i, kinds, p.GetCostUsd())
				}
				wantSavings := 0.0
				if b.Model == opus.Model {
					wantSavings = 4 - 0.2 // 1M cache-read tokens at (input - cache read) rate
				}
				if !near(p.GetCacheSavingsUsd(), wantSavings) {
					t.Errorf("bucket %d cache savings = %v; want %v", i, p.GetCacheSavingsUsd(), wantSavings)
				}
			}
			if tt.name == "priced" {
				// Opus 5.5 at 1M of each kind: input 4, output 20, cache read 0.2, write 5m 5, write 1h 8.
				o := out[0]
				if !near(o.GetInputCostUsd(), 4) || !near(o.GetOutputCostUsd(), 20) || !near(o.GetCacheReadCostUsd(), 0.2) ||
					!near(o.GetCacheWrite_5MCostUsd(), 5) || !near(o.GetCacheWrite_1HCostUsd(), 8) {
					t.Errorf("opus per-kind costs = %v", o)
				}
			}
		})
	}
}

func TestContextRereadUSD(t *testing.T) {
	at := time.Date(2026, 10, 12, 9, 0, 0, 0, time.UTC)
	hour := func(s thread.Thread) thread.Thread {
		s.LastResultAt, s.CacheExpiresAt = at, at.Add(time.Hour)
		return s
	}
	tests := []struct {
		name string
		s    thread.Thread
		want float64
	}{
		{name: "the answering model's 1 h write rate", s: hour(thread.Thread{ContextTokens: 1_000_000, ContextModel: "claude-opus-4-8", Model: "opus"}), want: 10},
		{name: "a 5 min TTL bills the 5 min rate", want: 6.25, s: thread.Thread{ContextTokens: 1_000_000, ContextModel: "claude-opus-4-8",
			LastResultAt: at, CacheExpiresAt: at.Add(5 * time.Minute)}},
		{name: "the row's model when it is a full id", s: hour(thread.Thread{ContextTokens: 1_000_000, Model: "claude-sonnet-4-6"}), want: 6},
		{name: "an alias alone is unpriced", s: hour(thread.Thread{ContextTokens: 1_000_000, Model: "haiku"})},
		{name: "an unknown model", s: hour(thread.Thread{ContextTokens: 1_000_000, ContextModel: "claude-next-1"})},
		{name: "no result yet", s: thread.Thread{ContextTokens: 0, ContextModel: "claude-opus-4-8"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := contextRereadUSD(tt.s); !near(got, tt.want) {
				t.Errorf("contextRereadUSD = %v, want %v", got, tt.want)
			}
		})
	}
}
