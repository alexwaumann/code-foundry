package command

import (
	"context"
	"testing"
)

// A page, a plugin, a thread and a CLI that a thread runs are asked when the command's own
// condition says so; the user's own call never is.
func TestOthersAreAsked(t *testing.T) {
	asks := othersAsked(func(context.Context, Context, Args) bool { return true })
	never := othersAsked(func(context.Context, Context, Args) bool { return false })
	always := othersAsked(nil)
	for _, tt := range []struct {
		who  string
		ctx  Context
		want bool
	}{
		{"the window", Context{Window: true, ActiveView: "thread"}, false},
		{"the CLI", Context{Origin: OriginCLI}, false},
		{"a page", Context{Window: true, Origin: OriginPage}, true},
		{"a plugin", Context{Origin: OriginPlugin}, true},
		{"a thread", Context{Agent: true, Origin: OriginCLI, CallerThreadID: "s1"}, true},
		{"a CLI in a thread", Context{Origin: OriginCLI, CallerThreadID: "s1"}, true},
	} {
		if got := asks(t.Context(), tt.ctx, Args{}); got != tt.want {
			t.Errorf("%s: asked %v, want %v", tt.who, got, tt.want)
		}
		if got := always(t.Context(), tt.ctx, Args{}); got != tt.want {
			t.Errorf("%s without a condition: asked %v, want %v", tt.who, got, tt.want)
		}
		if never(t.Context(), tt.ctx, Args{}) {
			t.Errorf("%s: asked though the condition says no", tt.who)
		}
	}
}
