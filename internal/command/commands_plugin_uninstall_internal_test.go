package command

import (
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestUninstallConfirm(t *testing.T) {
	tests := []struct {
		name         string
		p            *pageapi.PluginDetails
		purge        bool
		n            int
		wantQ, wantD string
	}{
		{name: "unknown", wantQ: "Uninstall hello?", wantD: "You can install it again later."},
		{name: "display name", p: &pageapi.PluginDetails{Name: "hello", DisplayName: "Hello"}, wantQ: "Uninstall Hello?", wantD: "You can install it again later."},
		{name: "dev", p: &pageapi.PluginDetails{Name: "hello", Dev: true}, purge: true,
			wantQ: "Uninstall hello?", wantD: "Your folder stays: you can link it again later. Its data, secrets and logs are deleted too, which cannot be undone."},
		{name: "bundled", p: &pageapi.PluginDetails{Name: "hello", Install: &pageapi.PluginInstallSource{Kind: "bundled"}}, purge: true, n: 2,
			wantQ: "Uninstall hello?",
			wantD: "It stays removed across app updates. You can restore it from Browse all. Its data and logs are deleted too, which cannot be undone. It removes its 2 threads."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			q, d := uninstallConfirm(tt.p, "hello", tt.purge, tt.n)
			if q != tt.wantQ || d != tt.wantD {
				t.Errorf("uninstallConfirm = %q, %q; want %q, %q", q, d, tt.wantQ, tt.wantD)
			}
		})
	}
}
