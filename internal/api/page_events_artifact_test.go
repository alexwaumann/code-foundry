package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/reflect/protoreflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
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
	for name, src := range artifactEventSources {
		if pluginSources[name] == 0 {
			t.Fatalf("unknown source %s: %+v", name, src)
		}
		check((&v1.Event{}).ProtoReflect().Descriptor(), eventFields{src.Field: src.Fields})
	}
	for _, tc := range []struct{ name, raw, want string }{
		{"threads", `{"threadList":{"snapshot":{"threads":[{"id":"s","flags":[{"plugin":"private"}]}]}}}`, `"id":"s"`},
		{"threads", `{"threadList":{"updated":{"id":"s","flags":[{"reason":"private"}],"labels":["api"],"linkedPullRequests":[{"slug":"o/r","number":7}]}}}`, `"linkedPullRequests":[{"repo":"o/r","number":7,"url":""}],"labels":["api"]`},
		{"thread", `{"thread":{"pending":{"threadId":"s","pending":[{"requestId":"r","summary":"private"}]}}}`, `"requestId":"r"`},
		{"workspace", `{"workspace":{"updated":{"id":"w","managedDir":"/m","members":["p"]}}}`, `"members":["p"],"managedDir":"/m"`},
		{"project", `{"project":{"projectUpdated":{"id":"p","remotes":["private"]}}}`, `"id":"p"`},
		{"action", `{"action":{"updated":{"command":"private","name":"test"}}}`, `"name":"test"`},
		{"gitops", `{"gitops":{"finished":{"id":"op","output":"private","summary":"private"}}}`, `"id":"op"`},
		{"plugin", `{"plugin":{"updated":{"name":"demo","logPath":"private"}}}`, `"name":"demo"`},
		{"settings", `{"settings":{"snapshot":{"revision":"42","values":{"private":"private"}}}}`, `"revision":"42"`},
		{"gh", `{"gh":{"polled":{"lastError":"private","fetchedAt":"2026-01-01T00:00:00Z"}}}`, `"fetchedAt"`},
		{"update", `{"update":{"status":{"currentVersion":"dev","lastCheckError":"private"}}}`, `"currentVersion":"dev"`},
		{"threads", `{"threadList":{"snapshot":{}}}`, `"snapshot":{"threads":[],"total":0}`},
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

// An event about a thread says what a read of it says, to both kinds of page: to a trusted
// file exactly that, to a plugin's page that and the rest of the app's message.
func TestThreadEventsMatchTheReads(t *testing.T) {
	raw := readResult(t, filepath.Join("..", "pageop", "testdata", "thread.get", "full"), "")
	thread := threadToProto(readThread())
	feed := NewPluginFeed(NewEvents(EventsDeps{}), nil)
	for name, ev := range map[string]*v1.ThreadListEvent{
		"updated":  {Event: &v1.ThreadListEvent_Updated{Updated: thread}},
		"snapshot": {Event: &v1.ThreadListEvent_Snapshot{Snapshot: &v1.ThreadListSnapshot{Threads: []*v1.Thread{thread}}}},
	} {
		ev := &v1.Event{Seq: 1 << 60, Event: &v1.Event_ThreadList{ThreadList: ev}}
		value := raw
		if name == "snapshot" {
			value = `{"threads":[` + raw + `],"total":1}`
		}
		want := `{"threadList":{"` + name + `":` + value + `}}`
		if got, err := artifactEventSources["threads"].encode(ev); err != nil || string(got) != want {
			t.Errorf("a trusted file gets\n%s %v\nwant\n%s", got, err, want)
		}
		got, ok := feed.encode(v1.EventSource_EVENT_SOURCE_THREAD_LIST, ev, false)
		var event, read any
		if err := errors.Join(json.Unmarshal(got.Event, &event), json.Unmarshal([]byte(want), &read)); !ok || err != nil {
			t.Fatal(ok, err)
		}
		missing := slices.DeleteFunc(without(event, read, name), func(at string) bool {
			return strings.Contains(at, ".snoozeEvent.args") // an object in the app's message, and a list in the read
		})
		if len(missing) > 0 {
			t.Errorf("a plugin's page gets %s\nwithout %q", got.Event, missing)
		}
		for _, old := range []string{`"slug":"o/r"`, `"claudeSessionId":"claude-session"`, `"seq":"1152921504606846976"`} {
			if !strings.Contains(string(got.Event), old) {
				t.Errorf("a plugin's page gets %s\nwithout %s", got.Event, old)
			}
		}
	}
}

// without are the places in want where got has something else. More in an object is fine.
func without(got, want any, at string) (out []string) {
	switch want := want.(type) {
	case map[string]any:
		got, _ := got.(map[string]any)
		for name, v := range want {
			out = append(out, without(got[name], v, at+"."+name)...)
		}
	case []any:
		got, _ := got.([]any)
		if len(got) != len(want) {
			return []string{at}
		}
		for i, v := range want {
			out = append(out, without(got[i], v, fmt.Sprintf("%s[%d]", at, i))...)
		}
	default:
		if got != want {
			out = []string{at}
		}
	}
	return out
}

func TestArtifactEventSubscription(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	e := newPageEnv(t)
	const html = "<!-- cf:artifact -->board"
	p := e.artifact(t, "activity.html", html)
	path := p.Path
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
	first, second := watch("workspace"), watch("workspace")
	expect(first, true, "one")
	expect(second, true, "one")
	f.ws.Put(workspace.Workspace{ID: "w-2", Name: "two"})
	expect(first, false, "two")
	expect(second, false, "two")
	e.trust(t, path, false)
	closed(first, connect.CodePermissionDenied)
	closed(second, connect.CodePermissionDenied)
	closed(watch("workspace"), connect.CodePermissionDenied)
	p = e.trust(t, path, true)
	next := watch("workspace")
	expect(next, true, "two")
	if err := os.WriteFile(path, []byte(html+"!"), 0600); err != nil {
		t.Fatal(err)
	}
	f.ws.Put(workspace.Workspace{ID: "w-3", Name: "three"})
	closed(next, connect.CodePermissionDenied)
}
