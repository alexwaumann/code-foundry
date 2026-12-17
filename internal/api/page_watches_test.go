package api

import (
	"fmt"
	"os"
	"testing"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
)

// A page's watches on one stream: what one value changes is one message for both kinds of
// page, a watch is refused alone, and the stream ends with the page or its trust.
func TestPageWatchStreams(t *testing.T) {
	p := newOperationPages(t)
	ctx := t.Context()
	mounted, err := p.client.plugin.WatchFrontendResources(ctx, connect.NewRequest(&v1.WatchFrontendResourcesRequest{
		Instance: p.mounted.Instance, Version: p.mounted.Version, Binding: p.mounted.Binding, Session: "mounted"}))
	if err != nil {
		t.Fatal(err)
	}
	file, err := p.client.page.WatchArtifactResources(ctx, connect.NewRequest(&v1.WatchArtifactResourcesRequest{
		Path: p.file.Path, ArtifactId: p.file.ArtifactId, DocumentId: p.file.DocumentId, Session: "file"}))
	if err != nil {
		t.Fatal(err)
	}
	type page struct {
		session string
		receive func() ([]*v1.PageWatchValue, bool)
		err     func() error
		end     func()
		code    connect.Code
	}
	pages := []page{
		{"mounted", func() ([]*v1.PageWatchValue, bool) { ok := mounted.Receive(); return mounted.Msg().GetValues(), ok }, mounted.Err, p.closeTab, 0},
		{"file", func() ([]*v1.PageWatchValue, bool) { ok := file.Receive(); return file.Msg().GetValues(), ok }, file.Err,
			func() { p.pages.trust(t, p.file.Path, false) }, connect.CodePermissionDenied},
	}
	change := func(session string, start ...*v1.PageWatch) error {
		_, err := p.client.plugin.ChangePageWatches(ctx, connect.NewRequest(&v1.ChangePageWatchesRequest{Session: session, Start: start}))
		return err
	}
	dashboard := func(title string) {
		p.gh.SetDashboard(gh.Dashboard{Authored: []gh.PullRequest{{Repo: "o/r", Number: 7, Title: title}}})
	}
	for _, pg := range pages {
		dashboard("First")
		// The next message as "id=what it tells", without the empty ones of a heartbeat.
		next := func() (out string) {
			t.Helper()
			for out == "" {
				values, ok := pg.receive()
				if !ok {
					t.Fatalf("%s: %v", pg.session, pg.err())
				}
				for _, v := range values {
					out += fmt.Sprintf("%d=%s %t\n", v.Id, told(v), v.Refused)
				}
			}
			return out
		}
		if values, ok := pg.receive(); !ok || len(values) != 0 {
			t.Fatalf("%s: the first message has %v, %v", pg.session, values, pg.err())
		}
		watch := func(id uint64, resource string, fields ...string) *v1.PageWatch {
			return &v1.PageWatch{Id: id, Resource: resource, ArgsJson: "{}", Select: fields}
		}
		if err := change(pg.session, watch(1, "pr.dashboard", "authored.items.title"), watch(2, "pr.dashboard", "authored.items.title", "authored.items.number")); err != nil {
			t.Fatal(err)
		}
		row := func(title string) string {
			return fmt.Sprintf("1={\"authored\":{\"items\":[{\"title\":%q}]}} false\n2={\"authored\":{\"items\":[{\"number\":7,\"title\":%q}]}} false\n", title, title)
		}
		// The two may start on either side of the first value.
		for got := next(); got != row("First"); got += next() {
			if len(got) > len(row("First")) {
				t.Fatalf("%s: %s", pg.session, got)
			}
		}
		dashboard("Second")
		if got := next(); got != row("Second") {
			t.Fatalf("%s: %s", pg.session, got)
		}
		if err := change(pg.session, watch(3, "pr.dashboard", "nope")); err != nil {
			t.Fatal(err)
		}
		if got, want := next(), "3=invalid: pr.dashboard has no field \"nope\" to select true\n"; got != want {
			t.Fatalf("%s: %s", pg.session, got)
		}
		pg.end()
		if values, ok := pg.receive(); ok {
			t.Fatalf("%s: %v after its end", pg.session, values)
		}
		if err := pg.err(); (err != nil || pg.code != 0) && connect.CodeOf(err) != pg.code {
			t.Fatalf("%s ended with %v", pg.session, err)
		}
		if err := change(pg.session); connect.CodeOf(err) != connect.CodeNotFound {
			t.Fatalf("%s: a change after its end: %v", pg.session, err)
		}
	}
	stream, err := p.client.page.WatchArtifactResources(ctx, connect.NewRequest(&v1.WatchArtifactResourcesRequest{
		Path: p.file.Path, ArtifactId: p.file.ArtifactId, DocumentId: p.file.DocumentId, Session: "untrusted"}))
	if err != nil {
		t.Fatal(err)
	}
	if stream.Receive() || connect.CodeOf(stream.Err()) != connect.CodePermissionDenied {
		t.Fatalf("opened for an untrusted page: %v", stream.Err())
	}
}

// A file edited by somebody else is another document, so what followed for the old one ends
// before it gets another value. A page in a frame goes on: its path is all that names it.
func TestPageWatchAfterAnEdit(t *testing.T) {
	for _, tc := range []struct {
		name, text string
		ends       bool
	}{
		{"self-contained.html", "<!-- cf:artifact v1 -->board", true},
		{"framed.html", `<script src="/cf/v1/bridge.js"></script>`, false},
	} {
		p := newOperationPages(t)
		doc := p.pages.artifact(t, tc.name, tc.text)
		q := &v1.WatchArtifactResourcesRequest{Path: doc.Path, Session: tc.name}
		if tc.ends {
			q.ArtifactId, q.DocumentId = doc.ArtifactID, doc.DocumentID
		}
		stream, err := p.client.page.WatchArtifactResources(t.Context(), connect.NewRequest(q))
		if err != nil {
			t.Fatal(err)
		}
		values := func() (string, bool) {
			for stream.Receive() {
				for _, v := range stream.Msg().Values {
					return told(v), true
				}
			}
			return "", false
		}
		if !stream.Receive() {
			t.Fatal(stream.Err())
		}
		if _, err := p.client.plugin.ChangePageWatches(t.Context(), connect.NewRequest(&v1.ChangePageWatchesRequest{Session: tc.name,
			Start: []*v1.PageWatch{{Id: 1, Resource: "pr.dashboard", ArgsJson: "{}", Select: []string{"authored.items.title"}}}})); err != nil {
			t.Fatal(err)
		}
		if _, ok := values(); !ok {
			t.Fatal(stream.Err())
		}
		if err := os.WriteFile(doc.Path, []byte(tc.text+" edited"), 0o600); err != nil {
			t.Fatal(err)
		}
		p.gh.SetDashboard(gh.Dashboard{Authored: []gh.PullRequest{{Repo: "o/r", Number: 7, Title: "New"}}})
		got, ok := values()
		if tc.ends && (ok || connect.CodeOf(stream.Err()) != connect.CodePermissionDenied) {
			t.Errorf("%s: got %s, %v", tc.name, got, stream.Err())
		}
		if !tc.ends && got != `{"authored":{"items":[{"title":"New"}]}}` {
			t.Errorf("%s: got %s, %v", tc.name, got, stream.Err())
		}
	}
}
