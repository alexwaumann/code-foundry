package plugin_test

import (
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A page or a plugin built for an earlier version that reads by a name from before 1.0.0 learns
// the name of now, whether it reads once or follows.
func TestReadsByTheirEarlierNames(t *testing.T) {
	e := testOps(t, func(*bus.Bus) []plugin.Provider {
		return []plugin.Provider{plugin.Watched(onThread, fake[threadArgs]{})}
	})
	e.start()
	got := e.m.ReadData(t.Context(), plugin.DataCall{Resource: "plugin.get"})
	wantFailure(t, got, pageapi.Invalid, "there is no resource \"plugin.get\"; `plugin.get` is now `plugin.list <plugin>`")

	board, _, _, _ := e.frontendCalls()
	if _, err := e.pageWatch(t.Context(), following(board, "checkout.skills", `{}`)); err == nil ||
		!strings.HasSuffix(err.Error(), "this page cannot run \"checkout.skills\"; `checkout.skills` is now `skill.list`") {
		t.Errorf("a page that follows checkout.skills: %v", err)
	}
}
