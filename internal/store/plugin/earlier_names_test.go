package plugin_test

import (
	"errors"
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

	// A trusted HTML page too, with the refusal it had before.
	const was = "unavailable artifact resource; `plugin.get` is now `plugin.list <plugin>`"
	got = e.m.ReadArtifactResource(t.Context(), "plugin.get", `{}`)
	if !errors.Is(got.Err, plugin.ErrInvalidArgument) || !strings.HasSuffix(got.Err.Error(), was) {
		t.Errorf("a file that reads plugin.get: %v", got.Err)
	}
	if _, err := e.fileWatch(t.Context(), "plugin.get", `{}`); !errors.Is(err, plugin.ErrInvalidArgument) || !strings.HasSuffix(err.Error(), was) {
		t.Errorf("a file that follows plugin.get: %v", err)
	}
	const notNow = "plugin.get cannot be prefetched; `plugin.get` is now `plugin.list <plugin>`"
	if err := e.m.PrefetchArtifactResource(t.Context(), "plugin.get", `{}`); !errors.Is(err, plugin.ErrInvalidArgument) || !strings.HasSuffix(err.Error(), notNow) {
		t.Errorf("a file that prefetches plugin.get: %v", err)
	}
}
