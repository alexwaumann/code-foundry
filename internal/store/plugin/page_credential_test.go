package plugin_test

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/proxyfetch/proxyfetchtest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

func TestPageCredentialService(t *testing.T) {
	ctx := t.Context()
	service := &proxyfetchtest.Service{Owner: "plugin:surf", Origin: "https://api.test", Token: "private"}
	e := newEnv(t, func(o *plugin.Options) { o.Services = service })
	mf := pluginsdk.Manifest{Name: "surf", Version: "1.0.0", Protocol: pluginsdk.ProtocolVersion, Surfaces: []pluginsdk.SurfaceSpec{{ID: "requests", Title: "Editor", Entry: "ui/index.html", Scope: pluginsdk.ScopeGlobal}}}
	dir := e.install(e.opts.Dir, "surf", "", mf)
	if err := os.MkdirAll(filepath.Join(dir, "ui"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "ui", "index.html"), []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	m := e.start()
	if _, err := m.Enable(ctx, "surf", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("surf", plugin.StateRunning)
	watch := (&surfEnv{env: e}).watch("requests", command.Context{})
	v := watch.view("credential page", func(v *plugin.SurfaceView) bool { return v.PreferencesID != "" })
	save := plugin.PageCredentialRequest{Instance: v.Instance, Binding: v.PreferencesID, Key: "token", Value: &service.Token, ServiceOrigin: service.Origin}
	saved, err := m.PageCredential(ctx, save)
	if err != nil || saved.ServiceOrigin != service.Origin {
		t.Fatal(err)
	}
	list, err := m.Secrets(ctx, "surf")
	if err != nil || len(list) != 1 || list[0].ServiceOrigin != service.Origin {
		t.Fatalf("list: %v %v", list, err)
	}
	target := service.Origin + "/items"
	read := plugin.PageCredentialRequest{Instance: v.Instance, Binding: v.PreferencesID, Key: "token", FetchURL: &target}
	deny := func(q plugin.PageCredentialRequest) {
		t.Helper()
		if got, err := m.PageCredential(ctx, q); err == nil || got.Response.Body != "" {
			t.Fatalf("granted: %+v", got)
		}
	}
	for _, mutate := range []func(*plugin.PageCredentialRequest){
		func(q *plugin.PageCredentialRequest) { other := "https://api.test.fake/items"; q.FetchURL = &other },
		func(q *plugin.PageCredentialRequest) { q.ServiceOrigin = service.Origin },
		func(q *plugin.PageCredentialRequest) { q.Value = &service.Token },
		func(q *plugin.PageCredentialRequest) { q.Binding = "inactive" },
		func(q *plugin.PageCredentialRequest) { q.Key = "other" },
	} {
		q := read
		mutate(&q)
		deny(q)
	}
	if service.Calls != 0 {
		t.Fatal("unapproved request reached service")
	}
	if out, err := m.PageCredential(ctx, read); err != nil || out.Response.Status != 200 || out.Response.Body != `{"count":3}` {
		t.Fatalf("read: %+v %v", out, err)
	}
	service.BeforeReply = func() {
		save.ServiceOrigin = ""
		save.ExpectedUpdatedAtMS = saved.UpdatedAtMS
		if _, err := m.PageCredential(ctx, save); err != nil {
			t.Fatal(err)
		}
	}
	deny(read)
	deny(read)
	if service.Calls != 2 {
		t.Fatal("ordinary replacement retained service grant")
	}
}

func TestPageCredential(t *testing.T) {
	for _, tc := range []struct {
		name    string
		backend bool
	}{{"frontend", false}, {"backend", true}} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			e := newEnv(t, nil)
			mf := pluginsdk.Manifest{Name: "surf", Version: "1.0.0", Protocol: pluginsdk.ProtocolVersion,
				Surfaces: []pluginsdk.SurfaceSpec{{ID: "requests", Title: "Editor", Entry: "ui/index.html", Scope: pluginsdk.ScopeGlobal}}}
			if tc.backend {
				mf.Exec = []string{"bin/plugin"}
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
			if got := call(req, nil); got.Plugin != "surf" || got.BackendAccess != tc.backend || got.UpdatedAtMS != 0 {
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
			// What every plugin page may do asks only for the mounted document.
			if name, err := m.PagePlugin(req.Instance, req.Binding); err != nil || name != "surf" {
				t.Fatalf("mounted page: %q, %v", name, err)
			}
			for _, ref := range [][2]string{{req.Instance, "other-plugin"}, {req.Instance, ""}, {"other", req.Binding}} {
				if _, err := m.PagePlugin(ref[0], ref[1]); !errors.Is(err, plugin.ErrFailedPrecondition) {
					t.Fatalf("page %q: %v", ref, err)
				}
			}
			saved := call(submit, nil)
			if saved.UpdatedAtMS == 0 || !reflect.DeepEqual(call(req, nil), saved) {
				t.Fatal("save did not publish metadata")
			}
			if tc.backend {
				e.waitLog("surf", "secret changed deleted=false key=api-token") // secret/changed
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
			if _, err := m.PagePlugin(req.Instance, req.Binding); !errors.Is(err, plugin.ErrFailedPrecondition) {
				t.Fatalf("page of an ended run: %v", err)
			}
			submit.ExpectedUpdatedAtMS = 0
			call(submit, plugin.ErrFailedPrecondition)
		})
	}
}
