package api

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/reflect/protoreflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/store/page"
	"github.com/alexwaumann/code-foundry/internal/store/workspace"
)

func TestArtifactEventFields(t *testing.T) {
	var check func(protoreflect.MessageDescriptor, eventFields)
	check = func(m protoreflect.MessageDescriptor, fields eventFields) {
		for key, children := range fields {
			fd := m.Fields().ByJSONName(key)
			if fd == nil || fd.IsMap() {
				t.Errorf("unexpected field %s.%s", m.FullName(), key)
				continue
			}
			if fd.Message() == nil || fd.Message().FullName() == "google.protobuf.Timestamp" {
				if children != nil {
					t.Errorf("expected a leaf at %s", fd.FullName())
				}
			} else if len(children) == 0 {
				t.Errorf("whole message at %s", fd.FullName())
			} else {
				check(fd.Message(), children)
			}
		}
	}
	for name, group := range map[string]string{"threads": "threads.read", "thread": "threads.read", "workspace": "projects.read", "project": "projects.read", "gitops": "projects.read", "action": "projects.read", "settings": "app.read", "plugin": "app.read", "update": "app.read", "gh": "pr.read"} {
		src, ok := artifactEventSources[name]
		if !ok || src.Group != group || pluginSources[name] == 0 {
			t.Fatalf("wrong mapping %s: %+v", name, src)
		}
		check((&v1.Event{}).ProtoReflect().Descriptor(), eventFields{src.Field: src.Fields})
	}
	for _, tc := range []struct{ name, raw, want string }{
		{"threads", `{"threadList":{"snapshot":{"threads":[{"id":"s","claudeSessionId":"private","lastError":"private"}]}}}`, `"id":"s"`},
		{"thread", `{"thread":{"pending":{"threadId":"s","pending":[{"requestId":"r","summary":"private"}]}}}`, `"requestId":"r"`},
		{"workspace", `{"workspace":{"updated":{"id":"w","managedDir":"private","members":["p"]}}}`, `"members":["p"]`},
		{"project", `{"project":{"projectUpdated":{"id":"p","remotes":["private"]}}}`, `"id":"p"`},
		{"action", `{"action":{"updated":{"command":"private","name":"test"}}}`, `"name":"test"`},
		{"gitops", `{"gitops":{"finished":{"id":"op","output":"private","summary":"private"}}}`, `"id":"op"`},
		{"plugin", `{"plugin":{"updated":{"name":"demo","logPath":"private"}}}`, `"name":"demo"`},
		{"settings", `{"settings":{"snapshot":{"revision":"42","values":{"private":"private"}}}}`, `"revision":"42"`},
		{"gh", `{"gh":{"polled":{"lastError":"private","fetchedAt":"2026-01-01T00:00:00Z"}}}`, `"fetchedAt"`},
		{"update", `{"update":{"status":{"currentVersion":"dev","lastCheckError":"private"}}}`, `"currentVersion":"dev"`},
		{"threads", `{"threadList":{"snapshot":{}}}`, `"snapshot":{}`},
		{"threads", `{"settings":{"snapshot":{"revision":"1"}}}`, ""},
		{"update", `{"update":{"restartRequested":{}}}`, ""},
		{"thread", `{"thread":{"snapshot":{}}}`, ""},
	} {
		var ev v1.Event
		if err := protojson.Unmarshal([]byte(tc.raw), &ev); err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		ev.Epoch = "private"
		out, err := artifactEventSources[tc.name].encode(&ev)
		if err != nil || (tc.want == "") != (out == nil) || strings.Contains(string(out), "private") || !strings.Contains(strings.ReplaceAll(string(out), " ", ""), tc.want) {
			t.Errorf("%s: %s %v", tc.name, out, err)
		}
		original, _ := protojson.Marshal(&ev)
		if strings.Contains(tc.raw, "private") && strings.Count(string(original), "private") < 2 {
			t.Fatalf("mutated %s event", tc.name)
		}
	}
}

func TestArtifactEventSubscription(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	e := newPageEnv(t)
	path := filepath.Join(e.root, "activity.html")
	const html = "<!-- cf:artifact -->board"
	if err := os.WriteFile(path, []byte(html), 0600); err != nil {
		t.Fatal(err)
	}
	if err := e.store.RecordGeneration(ctx, path, "", nil, html); err != nil {
		t.Fatal(err)
	}
	p, err := e.store.ArtifactPermissions(ctx, path, nil)
	if err != nil {
		t.Fatal(err)
	}
	set := func(group string, allow bool) {
		t.Helper()
		c := page.PermissionChange{ArtifactID: p.ArtifactID, Revision: p.Revision}
		if allow {
			c.Allow = []string{group}
		} else {
			c.Deny = []string{group}
		}
		p, err = e.store.SetArtifactPermissions(ctx, path, c)
		if err != nil {
			t.Fatal(err)
		}
	}
	f := newEventsFixture(t)
	f.ws.Put(workspace.Workspace{ID: "w-1", Name: "one", Members: []string{"p"}})
	h := NewPage(e.store, e.root, nil).WithEvents(f.events)
	srv := httptest.NewServer(h.Route().Handler)
	t.Cleanup(srv.Close)
	client := codefoundryv1connect.NewPageServiceClient(srv.Client(), srv.URL)
	watch := func(source string) *connect.ServerStreamForClient[v1.ArtifactEvent] {
		t.Helper()
		r := &v1.WatchArtifactEventsRequest{Path: path, ArtifactId: p.ArtifactID, DocumentId: p.DocumentID, Source: source}
		stream, err := client.WatchArtifactEvents(ctx, connect.NewRequest(r))
		if err != nil {
			t.Fatal(err)
		}
		return stream
	}
	closed := func(s *connect.ServerStreamForClient[v1.ArtifactEvent], code connect.Code) {
		t.Helper()
		if s.Receive() || connect.CodeOf(s.Err()) != code {
			t.Fatalf("wanted %v, got %v %v", code, s.Msg(), s.Err())
		}
		_ = s.Close()
	}
	expect := func(s *connect.ServerStreamForClient[v1.ArtifactEvent], snapshot bool, want string) {
		t.Helper()
		if !s.Receive() || s.Msg().Snapshot != snapshot || !json.Valid([]byte(s.Msg().EventJson)) || !strings.Contains(s.Msg().EventJson, want) {
			t.Fatalf("event %s: %v %v", want, s.Msg(), s.Err())
		}
	}
	closed(watch("ui"), connect.CodeInvalidArgument)
	closed(watch("terminal"), connect.CodeInvalidArgument)
	closed(watch("workspace"), connect.CodePermissionDenied)
	set("projects.read", true)
	closed(watch("threads"), connect.CodePermissionDenied)
	closed(watch("settings"), connect.CodePermissionDenied)
	first, second := watch("workspace"), watch("workspace")
	expect(first, true, "one")
	expect(second, true, "one")
	set("threads.read", false)
	f.ws.Put(workspace.Workspace{ID: "w-2", Name: "two"})
	expect(first, false, "two")
	expect(second, false, "two")
	set("projects.read", false)
	set("projects.read", true)
	closed(first, connect.CodePermissionDenied)
	closed(second, connect.CodePermissionDenied)
	next := watch("workspace")
	expect(next, true, "two")
	if err := os.WriteFile(path, []byte(html+"!"), 0600); err != nil {
		t.Fatal(err)
	}
	f.ws.Put(workspace.Workspace{ID: "w-3", Name: "three"})
	closed(next, connect.CodePermissionDenied)
}
