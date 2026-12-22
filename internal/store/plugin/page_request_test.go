package plugin_test

import (
	"context"
	"encoding/json"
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

type requestSurface struct {
	still
	host *pluginsdk.Host
}

func newRequestSurface(ctx context.Context, h *pluginsdk.Host, open pluginsdk.SurfaceOpen) (pluginsdk.Surface, error) {
	p := pluginsdk.Page{Key: "editor", Title: "Editor", Requests: []pluginsdk.PageRequest{{Name: "submit"}, {Name: "huge"}, {Name: "fail"}, {Name: "replace"}}}
	return &requestSurface{host: h}, h.UpdatePage(ctx, open.Instance, p)
}

func (s *requestSurface) Request(ctx context.Context, req pluginsdk.SurfaceRequest) (any, error) {
	switch req.Name {
	case "huge":
		return strings.Repeat("a", pluginsdk.MaxPageReply), nil
	case "fail":
		return nil, errors.New("try a different value")
	case "replace":
		return "old document", s.host.UpdatePage(ctx, req.Instance, pluginsdk.Page{Key: "different", Title: "Next"})
	case "submit":
		type fields struct {
			Count int `json:"count"`
		}
		value, err := pluginsdk.DecodePageInput[fields](req)
		if err != nil {
			return nil, err
		}
		return value, s.host.UpdatePage(ctx, req.Instance, pluginsdk.Page{Key: "editor", Title: "Editor", Model: value, Requests: []pluginsdk.PageRequest{{Name: "replace"}}})
	}
	return nil, fmt.Errorf("unexpected request")
}

// A real executable over the SDK's JSON-RPC connection. A revision sent
// from inside a handler must reach the live page without losing its reply.
func TestPageBackend(t *testing.T) {
	e := newEnv(t, nil)
	mf := pluginsdk.Manifest{Name: "surf", Version: "1.0.0", Protocol: pluginsdk.ProtocolVersion, Exec: []string{"bin/plugin"},
		Surfaces: []pluginsdk.SurfaceSpec{{ID: "requests", Title: "Requests", Entry: "ui/index.html", Scope: pluginsdk.ScopeGlobal}}}
	pkg := e.install(e.opts.Dir, "surf", "", mf)
	if err := os.MkdirAll(filepath.Join(pkg, "ui"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pkg, "ui/index.html"), []byte("ok"), 0600); err != nil {
		t.Fatal(err)
	}
	script := fmt.Sprintf("#!/bin/sh\n%s=1 exec '%s'\n", surfaceHelperEnv, plugin.HelperBin(t))
	if err := os.WriteFile(filepath.Join(pkg, "bin/plugin"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	m := e.start()
	if _, err := m.Enable(t.Context(), "surf", true); err != nil {
		t.Fatal(err)
	}
	e.waitState("surf", plugin.StateRunning)
	w := (&surfEnv{env: e}).watch("requests", command.Context{})
	v := w.view("first page", contains(`"requests":[{"name":"submit"`))
	r := pluginsdk.SurfaceRequest{Instance: v.Instance, Version: v.Version, Name: "submit", Input: json.RawMessage(`{"count":0}`)}
	check := func(req pluginsdk.SurfaceRequest, binding string, want error) string {
		t.Helper()
		data, err := m.RequestPageBackend(t.Context(), binding, req)
		if !errors.Is(err, want) {
			t.Fatalf("%s: got %s %v, want %v", req.Name, data, err, want)
		}
		return string(data)
	}
	check(r, "wrong", plugin.ErrFailedPrecondition)
	bad := r
	bad.Version++
	check(bad, v.PreferencesID, plugin.ErrFailedPrecondition)
	for _, name := range []string{"undeclared", "huge", "fail"} {
		bad = r
		bad.Name = name
		want := plugin.ErrPluginRefused
		if name == "undeclared" {
			want = plugin.ErrFailedPrecondition
		}
		check(bad, v.PreferencesID, want)
	}
	for _, input := range []string{"null", "[]", "1", "{", strings.Repeat(" ", 8192) + "{}"} {
		bad = r
		bad.Input = json.RawMessage(input)
		check(bad, v.PreferencesID, plugin.ErrInvalidArgument)
	}
	bad.Input = json.RawMessage(`{"count":0,"extra":true}`)
	check(bad, v.PreferencesID, plugin.ErrPluginRefused)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := m.RequestPageBackend(ctx, v.PreferencesID, r); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if data := check(r, v.PreferencesID, nil); data != `{"count":0}` {
		t.Fatal(data)
	}
	next := w.view("updated page", contains(`"count":0`))
	check(r, v.PreferencesID, plugin.ErrFailedPrecondition)
	r.Version = next.Version
	check(r, next.PreferencesID, plugin.ErrFailedPrecondition)
	r.Name = "replace"
	// It was done, whatever is on screen by then.
	if data := check(r, next.PreferencesID, nil); data != `"old document"` {
		t.Fatal(data)
	}
	w.cancel()
	for range w.ch {
	}
	check(r, next.PreferencesID, plugin.ErrFailedPrecondition)
}
