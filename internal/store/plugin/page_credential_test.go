package plugin_test

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

func TestPageCredential(t *testing.T) {
	for _, tc := range []struct {
		name         string
		backend, raw bool
	}{{"frontend", false, false}, {"backend", true, false}, {"granted", true, true}} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			e := newEnv(t, nil)
			mf := pluginsdk.Manifest{Name: "surf", Version: "1.0.0", Protocol: 1, UIVersion: 2,
				Surfaces: []pluginsdk.SurfaceSpec{{ID: "requests", Title: "Editor", Entry: "ui/index.html", Scope: pluginsdk.ScopeGlobal}}}
			if tc.backend {
				mf.Exec = []string{"bin/plugin"}
				mf.Permissions.Secrets = tc.raw
			}
			dir := e.install(e.opts.Dir, "surf", "", mf)
			if err := os.MkdirAll(filepath.Join(dir, "ui"), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, "ui", "index.html"), []byte("test"), 0600); err != nil {
				t.Fatal(err)
			}
			if tc.backend {
				script := fmt.Sprintf("#!/bin/sh\n%s=1 exec '%s'\n", surfaceHelperEnv, plugin.HelperBin(t))
				if err := os.WriteFile(filepath.Join(dir, "bin", "plugin"), []byte(script), 0755); err != nil {
					t.Fatal(err)
				}
			}
			m := e.start()
			if _, err := m.Enable(ctx, "surf", true); err != nil {
				t.Fatal(err)
			}
			e.waitState("surf", plugin.StateRunning)
			watch := (&surfEnv{env: e}).watch("requests", command.Context{})
			v := watch.view("credential page", func(v *plugin.SurfaceView) bool { return v.PreferencesID != "" })
			req := plugin.PageCredentialRequest{Instance: v.Instance, Binding: v.PreferencesID, Key: "api-token"}
			call := func(q plugin.PageCredentialRequest, want error) plugin.PageCredentialInfo {
				t.Helper()
				got, err := m.PageCredential(ctx, q)
				if !errors.Is(err, want) {
					t.Fatalf("credential request: %v, want %v", err, want)
				}
				return got
			}
			if got := call(req, nil); got.Plugin != "surf" || got.BackendAccess != tc.raw || got.UpdatedAtMS != 0 {
				t.Fatalf("unexpected initial metadata: %+v", got)
			}
			invalid := req
			invalid.Key = "../other"
			call(invalid, plugin.ErrInvalidArgument)
			for _, s := range []string{"", strings.Repeat("x", plugin.MaxSecretBytes+1), "\xff"} {
				invalid = req
				invalid.Value = &s
				call(invalid, plugin.ErrInvalidArgument)
			}
			value := "sample-Ω"
			submit := req
			submit.Value = &value
			stale := submit
			stale.Binding = "other-plugin"
			call(stale, plugin.ErrFailedPrecondition)
			saved := call(submit, nil)
			if saved.UpdatedAtMS == 0 || call(req, nil) != saved {
				t.Fatal("save did not publish metadata")
			}
			value = "rotated"
			call(submit, plugin.ErrFailedPrecondition)
			submit.ExpectedUpdatedAtMS = saved.UpdatedAtMS
			wrongSharing := submit
			wrongSharing.ExpectedSharingRevision = "changed"
			call(wrongSharing, plugin.ErrFailedPrecondition)
			if updated := call(submit, nil); updated.UpdatedAtMS <= saved.UpdatedAtMS {
				t.Fatal("stale credential revision")
			}
			call(submit, plugin.ErrFailedPrecondition)
			if got, ok, err := e.secrets.Get(ctx, "surf", req.Key); err != nil || !ok || got != value {
				t.Fatal("wrong Keychain item")
			}
			submit.ExpectedUpdatedAtMS = call(req, nil).UpdatedAtMS
			if err := m.DeleteSecret(ctx, "surf", req.Key); err != nil {
				t.Fatal(err)
			}
			call(submit, plugin.ErrFailedPrecondition)
			if call(req, nil).UpdatedAtMS != 0 {
				t.Fatal("stale editor restored deleted item")
			}
			if _, err := m.Restart(ctx, "surf"); err != nil {
				t.Fatal(err)
			}
			e.waitState("surf", plugin.StateRunning)
			call(req, plugin.ErrFailedPrecondition)
			submit.ExpectedUpdatedAtMS = 0
			call(submit, plugin.ErrFailedPrecondition)
		})
	}
}
