package command_test

import (
	"reflect"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/page/pagetest"
)

func TestPageTrustMessage(t *testing.T) {
	path := "/external.html"
	b := &pagetest.Backend{Pages: map[string]page.Access{path: {Path: path, TrustState: page.TrustSandbox, Owner: "t-1", Owners: []page.Owner{{Thread: "t-1", How: page.Shown}}, Consent: page.Allowed}}}
	r := pageRegistry(t, b)
	result, err := r.Invoke(t.Context(), command.Context{Origin: command.OriginCLI}, "page.get", map[string]string{"path": path})
	if err != nil || !strings.Contains(result.Message, "no bridge") || !strings.Contains(result.Message, "t-1") || strings.Contains(result.Message, "gets its bridge") {
		t.Fatalf("wrong bridge status: %s %v", result.Message, err)
	}
}

func TestPageTrustCommand(t *testing.T) {
	args := map[string]string{"path": "/board.html", "revision": "reviewed", "action": "trust"}
	b := &pagetest.Backend{Pages: map[string]page.Access{"/board.html": {Path: "/board.html", TrustRevision: "reviewed"}}}
	r := pageRegistry(t, b)
	for _, tt := range []struct {
		caller  command.Context
		allowed bool
	}{
		{command.Context{ActiveView: "file"}, true},
		{command.Context{Origin: command.OriginCLI}, true},
		{command.Context{Origin: command.OriginPage, ActiveView: "file"}, false},
		{command.Context{Origin: command.OriginPlugin, ActiveView: "file"}, false},
		{command.Context{Origin: command.OriginCLI, ActiveThreadID: "t-1"}, false},
		{command.Context{}, false},
	} {
		_, err := r.Invoke(t.Context(), tt.caller, "page.trust.set", args, command.Confirmed(true))
		if tt.allowed && err != nil || !tt.allowed && connect.CodeOf(err) != connect.CodePermissionDenied {
			t.Fatalf("%+v: %v", tt, err)
		}
	}
	args["revision"] = "stale"
	if _, err := r.Invoke(t.Context(), command.Context{ActiveView: "file"}, "page.trust.set", args); connect.CodeOf(err) != connect.CodeAborted {
		t.Fatalf("stale: %v", err)
	}
}

func TestPagePermissionCommands(t *testing.T) {
	get := map[string]string{"path": "/board.html", "request": "pr.read\nthreads.read"}
	set := map[string]string{"path": "/board.html", "artifact": "id", "revision": "rev", "allow": "pr.read\nthreads.read", "deny": "background.active"}
	p := page.PermissionSnapshot{Path: "/board.html", ArtifactID: "id", Revision: "rev", Groups: []page.ArtifactPermission{{Name: "pr.read", Description: "read PRs", Decision: "allow"}}}
	for _, tt := range []struct {
		name   string
		caller command.Context
		user   bool
	}{
		{"window", command.Context{ActiveView: "page", ActiveThreadID: "t-1"}, true},
		{"cli", command.Context{Origin: command.OriginCLI}, true},
		{"page", command.Context{Origin: command.OriginPage, ActiveView: "page"}, false},
		{"plugin", command.Context{Origin: command.OriginPlugin, ActiveView: "page"}, false},
		{"agent", command.Context{Origin: command.OriginCLI, ActiveThreadID: "t-1"}, false},
		{"agent with view", command.Context{Origin: command.OriginCLI, ActiveThreadID: "t-1", ActiveView: "page"}, false},
		{"unknown", command.Context{Origin: command.OriginUnknown}, false},
		{"no view", command.Context{}, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			b := &pagetest.Backend{Review: p}
			reg := pageRegistry(t, b)
			for name, args := range map[string]map[string]string{"page.permissions.get": get, "page.permissions.set": set} {
				result, err := reg.Invoke(t.Context(), tt.caller, name, args, command.Confirmed(true))
				if !tt.user {
					if connect.CodeOf(err) != connect.CodePermissionDenied || b.Requested != nil || b.Change.ArtifactID != "" {
						t.Fatalf("%s reached store or returned wrong error: %v", name, err)
					}
					continue
				}
				if err != nil || !reflect.DeepEqual(result.JSON, p) || !strings.Contains(result.Message, "allow  pr.read  read PRs") {
					t.Fatalf("%s: %+v, %v", name, result, err)
				}
			}
			if tt.user {
				want := page.PermissionChange{ArtifactID: "id", Revision: "rev", Allow: []string{"pr.read", "threads.read"}, Deny: []string{"background.active"}}
				if !reflect.DeepEqual(b.Change, want) || !slices.Equal(b.Requested, want.Allow) {
					t.Fatalf("review %v change %+v", b.Requested, b.Change)
				}
			}
		})
	}
	for err, code := range map[error]connect.Code{page.ErrUnverifiedArtifact: connect.CodeFailedPrecondition, page.ErrStalePermissions: connect.CodeAborted, page.ErrInvalidArgument: connect.CodeInvalidArgument} {
		reg := pageRegistry(t, &pagetest.Backend{Err: err})
		if _, got := reg.Invoke(t.Context(), command.Context{Origin: command.OriginCLI}, "page.permissions.set", set); connect.CodeOf(got) != code {
			t.Fatalf("%v: %v, want %v", err, got, code)
		}
	}
}
