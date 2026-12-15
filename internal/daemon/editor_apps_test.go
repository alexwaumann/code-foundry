package daemon

import (
	"context"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
)

type refreshes chan struct{}

func (r refreshes) RefreshEditorApps() { r <- struct{}{} }

// Every settings change makes the desktop store look for editors again, until the glue
// is stopped. What a refresh does is TestOpenEditorApp's (desktop).
func TestEditorAppsRefresh(t *testing.T) {
	b, got := bus.New(), make(refreshes)
	stop := startEditorAppsRefresh(context.Background(), got, b)
	for range 2 {
		bus.Publish(b, settings.Changed{})
		select {
		case <-got:
		case <-time.After(5 * time.Second):
			t.Fatal("a settings change refreshed nothing")
		}
	}
	stop()
	if n := bus.Publish(b, settings.Changed{}); n != 0 {
		t.Errorf("%d subscribers left after stop", n)
	}
}
