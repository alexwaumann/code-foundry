package plugintest_test

import (
	"context"
	"testing"

	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/plugintest"
)

func TestSharedSecrets(t *testing.T) {
	started := make(chan *pluginsdk.Host, 1)
	p := pluginsdk.Plugin{Init: func(_ context.Context, h *pluginsdk.Host) error { started <- h; return nil }}
	s := plugintest.SharedSecret{Owner: "notes", Key: "token", Value: "fixture", Replace: pluginsdk.SecretAllowed}
	h := plugintest.Start(t, p, plugintest.Options{Granted: pluginsdk.Permissions{Secrets: true}, SharedSecrets: []plugintest.SharedSecret{s}})
	backend := <-started
	if !backend.HasCapability(pluginsdk.SecretSharingCapability) {
		t.Fatal("capability missing")
	}
	secrets := backend.Secrets()
	ctx := t.Context()
	if d, err := secrets.RequestAccess(ctx, "notes", "token", pluginsdk.SecretRead); err != nil || d != pluginsdk.SecretPending {
		t.Fatalf("request: %v %v", d, err)
	}
	if _, ok, err := secrets.GetShared(ctx, "notes", "token"); ok || pluginsdk.ErrorCode(err) != pluginsdk.CodePermissionDenied {
		t.Fatalf("pending read: %v", err)
	}
	if err := secrets.ReplaceShared(ctx, "notes", "token", "rotated"); err != nil {
		t.Fatal(err)
	}
	saved, ok := h.SharedSecret("notes", "token")
	if !ok || saved.Value != "rotated" {
		t.Fatal("missing replacement")
	}
	saved.Read, saved.Replace = pluginsdk.SecretAllowed, pluginsdk.SecretDenied
	h.SetSharedSecret(saved)
	if err := secrets.ReplaceShared(ctx, "notes", "token", "blocked"); pluginsdk.ErrorCode(err) != pluginsdk.CodePermissionDenied {
		t.Fatalf("revoked replacement: %v", err)
	}
	if value, ok, err := secrets.GetShared(ctx, "notes", "token"); !ok || err != nil || value != "rotated" {
		t.Fatalf("allowed read: %v", err)
	}
	if _, ok, err := secrets.Get(ctx, "token"); ok || err != nil {
		t.Fatal("shared key leaked into own keys")
	}
}
