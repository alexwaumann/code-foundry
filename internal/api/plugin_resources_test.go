package api

import (
	"context"
	"encoding/json"
	"slices"
	"testing"

	"connectrpc.com/connect"
	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A watch sends a page's failures with their codes, and goes on after them. A refusal ends
// it, with its code beside the error.
func TestWatchFrontendResource(t *testing.T) {
	_, surfaces, c := newSurfaceServer(t)
	surfaces.Resource = func(ctx context.Context, r plugin.FrontendCall) (<-chan plugin.ResourceSnapshot, error) {
		if r.Instance != "demo/global" || r.Binding != "binding" || r.Version != 4 || r.Command != "pr.viewer" || r.ArgsJSON != "{}" || !r.ReadOnly {
			return nil, pageapi.Errorf(pageapi.Invalid, "another call")
		}
		ch := make(chan plugin.ResourceSnapshot, 3)
		ch <- plugin.ResourceSnapshot{Err: plugin.ErrFailedPrecondition}
		ch <- plugin.ResourceSnapshot{Err: pageapi.Errorf(pageapi.Unavailable, "offline")}
		ch <- plugin.ResourceSnapshot{Data: json.RawMessage(`{"authenticated":false}`)}
		close(ch)
		return ch, nil
	}
	watch := func(version uint64) (got []string, err error) {
		t.Helper()
		s, err := c.WatchFrontendResource(t.Context(), connect.NewRequest(&v1.WatchFrontendResourceRequest{Instance: "demo/global", Binding: "binding", Version: version, Resource: "pr.viewer", ArgsJson: "{}"}))
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
		for s.Receive() {
			// On a busy machine a heartbeat can come before a value that is ready.
			if m := told(s.Msg()); m != "" {
				got = append(got, m)
			}
		}
		return got, s.Err()
	}
	want := []string{"failed: failed precondition", "unavailable: offline", `{"authenticated":false}`}
	if got, err := watch(4); err != nil || !slices.Equal(got, want) {
		t.Errorf("got %q %v, want %q", got, err, want)
	}
	if got, err := watch(5); got != nil || err == nil || failureCode(t, err) != "invalid" {
		t.Errorf("refused: %q %v", got, err)
	}
}
