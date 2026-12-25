package api

import (
	"context"
	"testing"
)

// A page acts for the thread the window says, while that one is live; for none otherwise, and
// the call is not refused for it.
func TestArtifactActionThread(t *testing.T) {
	live := func(_ context.Context, id string) bool { return id == "s-live" }
	tests := []struct {
		name, id, want string
		live           LiveThread
	}{
		{name: "a live thread", id: "s-live", want: "s-live", live: live},
		{name: "one the daemon does not know, or archived or removed", id: "s-gone", want: "", live: live},
		{name: "none", id: "", want: "", live: live},
		{name: "no way to tell", id: "s-live", want: ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			a := artifactActions{live: tt.live}
			if got := a.thread(t.Context(), tt.id); got != tt.want {
				t.Errorf("thread(%q) = %q, want %q", tt.id, got, tt.want)
			}
		})
	}
}
