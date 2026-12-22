package plugin

import (
	"maps"
	"slices"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/pluginproto"
)

// The host serves the methods that the protocol declares as a plugin's, each as the kind it is
// declared as: a request has one answer, which a second form as a notification would lose.
func TestHostMethodsDeclared(t *testing.T) {
	var requests, notifications []string
	for _, m := range pluginproto.Methods() {
		switch {
		case m.FromHost:
		case m.Notification:
			notifications = append(notifications, m.Name)
		default:
			requests = append(requests, m.Name)
		}
	}
	for _, tt := range []struct {
		kind             string
		served, declared []string
	}{
		{"requests", slices.Collect(maps.Keys(hostMethods)), requests},
		{"notifications", slices.Collect(maps.Keys(hostNotifications)), notifications},
	} {
		slices.Sort(tt.served)
		slices.Sort(tt.declared)
		if !slices.Equal(tt.served, tt.declared) {
			t.Errorf("%s: the host serves %v, pluginproto.Methods declares %v", tt.kind, tt.served, tt.declared)
		}
	}
}
