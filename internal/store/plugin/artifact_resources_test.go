package plugin_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

func TestArtifactReads(t *testing.T) {
	var got plugin.ResourceQuery
	e := resources(t, func(_ context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
		got = q
		return json.RawMessage("{}"), nil
	})
	e.start()
	for name, args := range map[string]string{
		"pr.viewer":    "{}",
		"pr.dashboard": `{"projects":true}`,
		"pr.branch":    `{"repo":"o/r","branch":"feature"}`,
		"pr.detail":    `{"repo":"o/r","number":1}`,
		"pr.reviewers": `{"repo":"o/r","number":1,"query":"Ada"}`,
		"pr.diff":      `{"repo":"o/r","number":1,"headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}`,
		"pr.file":      `{"repo":"o/r","number":1,"headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","path":"file.go"}`,
	} {
		if res := e.m.ReadArtifactResource(t.Context(), name, args); res.Err != nil || got.Name != name || string(res.Data) != "{}" {
			t.Fatalf("%s: %+v %v", name, got, res.Err)
		}
	}
}

func TestArtifactResourceProvider(t *testing.T) {
	var calls atomic.Int32
	e := resources(t, func(_ context.Context, q plugin.ResourceQuery) (json.RawMessage, error) {
		return json.RawMessage(fmt.Sprint(calls.Add(1))), nil
	})
	e.start()
	for _, tc := range []struct{ resource, args string }{
		{"pr.close", "{}"}, {"pr.show", "{}"}, {"thread.list", "{}"}, {"pr.unknown", "{}"},
		{"pr.viewer", "{\"token\":true}"}, {"pr.detail", "{}"}, {"pr.file", "{}"}, {"pr.branch", "[]"},
	} {
		if got := e.m.ReadArtifactResource(t.Context(), tc.resource, tc.args); !errors.Is(got.Err, plugin.ErrInvalidArgument) || got.Data != nil {
			t.Fatalf("invalid query: %+v", got)
		}
	}
	for _, name := range []string{"pr.file", "pr.diff", "thread.list", "pr.merge"} {
		if _, err := e.m.WatchArtifactResource(t.Context(), "doc", name, "{}"); !errors.Is(err, plugin.ErrInvalidArgument) {
			t.Fatalf("watched %s: %v", name, err)
		}
	}
	if calls.Load() != 0 {
		t.Fatal("rejected request reached provider")
	}
	if got := e.m.ReadArtifactResource(t.Context(), "pr.viewer", "{}"); got.Err != nil || string(got.Data) != "1" {
		t.Fatalf("read: %+v", got)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var watches []<-chan plugin.ResourceSnapshot
	for i := 0; i < 16; i++ {
		ch, err := e.m.WatchArtifactResource(ctx, "doc", "pr.viewer", "{}")
		if err != nil {
			t.Fatal(err)
		}
		if string(snapshot(t, ch).Data) != "2" {
			t.Fatal("did not share producer")
		}
		watches = append(watches, ch)
	}
	if _, err := e.m.WatchArtifactResource(ctx, "doc", "pr.viewer", "{}"); !errors.Is(err, plugin.ErrFailedPrecondition) {
		t.Fatal("missing document limit")
	}
	other, err := e.m.WatchArtifactResource(t.Context(), "other", "pr.viewer", "{}")
	if err != nil || string(snapshot(t, other).Data) != "2" {
		t.Fatal("second document blocked")
	}
	cancel()
	for _, ch := range watches {
		waitClosed(t, ch)
	}
	if calls.Load() != 2 {
		t.Fatal("duplicate producer")
	}
}
