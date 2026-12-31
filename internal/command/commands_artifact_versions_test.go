package command_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// versioned are someArtifacts with the page saved and at version 2 of 3.
func versioned() *commandtest.Artifacts {
	arts := someArtifacts()
	at := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	p := arts.Recs[0]
	p.Saved, p.Current = true, 2
	for n := 1; n <= 3; n++ {
		p.Versions = append(p.Versions, artifact.Version{Number: n, CreatedAt: at.Add(time.Duration(n) * time.Minute), Size: int64(100 * n), ThreadID: "s-aaaaaaaaaaa1",
			Files: []artifact.VersionFile{{Name: "usage.html", Size: int64(100 * n), SHA256: "x"}}})
	}
	p.Links = []artifact.Link{{ThreadID: "s-aaaaaaaaaaa1", Source: artifact.Attached}}
	return arts
}

// artifact.save puts one in by its id or its file, and takes one out; one that no thread links
// then goes, which it asks about first.
func TestArtifactSave(t *testing.T) {
	ctx := context.Background()
	arts := someArtifacts()
	reg, _ := panelRegistryWith(t, &commandtest.Thread{}, panelDeps{artifacts: arts})
	res, err := reg.Invoke(ctx, command.Context{}, "artifact.save", map[string]string{"artifact": docArtifact})
	if err != nil {
		t.Fatal(err)
	}
	if out := res.JSON.(pageapi.Artifact); !out.Saved || out.Current != 1 || len(out.Versions) != 1 {
		t.Errorf("JSON = %+v", out)
	}
	if res, err = reg.Invoke(ctx, command.Context{}, "artifact.save", map[string]string{"path": "/home/notes.md"}); err != nil {
		t.Fatal(err)
	}
	adopted := res.JSON.(pageapi.Artifact).ID
	if want := []string{"save " + docArtifact + " true", "adopt " + adopted, "save " + adopted + " true"}; !slices.Equal(arts.Did, want) {
		t.Errorf("did %q, want %q", arts.Did, want)
	}

	// Out again: the one no thread links goes, after a question.
	_, err = reg.Invoke(ctx, command.Context{}, "artifact.save", map[string]string{"path": "/home/notes.md", "saved": "false"})
	var ask *command.ConfirmError
	if !errors.As(err, &ask) || ask.Text() != "Delete notes.md?\nNo thread uses it, so taking it out of the library deletes it." || ask.Label != "Delete artifact" {
		t.Fatalf("err = %v, want the question", err)
	}
	if res, err = reg.Invoke(ctx, command.Context{}, "artifact.save", map[string]string{"artifact": adopted, "saved": "false"}, command.Confirmed(true)); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(res.Message, "deleted it") || slices.ContainsFunc(arts.Recs, func(a *artifact.Artifact) bool { return a.ID == adopted }) {
		t.Errorf("message %q; records %v", res.Message, arts.Recs)
	}

	// One a thread links stays, without a question.
	arts.Recs[1].Links = []artifact.Link{{ThreadID: "s-1", Source: artifact.Attached}}
	if res, err = reg.Invoke(ctx, command.Context{}, "artifact.save", map[string]string{"artifact": docArtifact, "saved": "false"}); err != nil {
		t.Fatal(err)
	}
	if out := res.JSON.(pageapi.Artifact); out.Saved || !strings.Contains(res.Message, "goes with the last thread") {
		t.Errorf("message %q, JSON %+v", res.Message, out)
	}

	for _, args := range []map[string]string{{}, {"artifact": docArtifact, "path": "/wt/plan.md"}} {
		_, err := reg.Invoke(ctx, command.Context{}, "artifact.save", args)
		var argErr *command.ArgError
		if !errors.As(err, &argErr) {
			t.Errorf("save %v: err = %v, want an ArgError", args, err)
		}
	}
	_, err = reg.Invoke(ctx, command.Context{}, "artifact.save", map[string]string{"path": "/home/none.md", "saved": "false"})
	checkItemErr(t, err, 0, "path")
}

// artifact.delete asks, saying what goes and what stays, and deletes.
func TestArtifactDelete(t *testing.T) {
	arts := versioned()
	reg, _ := panelRegistryWith(t, &commandtest.Thread{}, panelDeps{artifacts: arts})
	_, err := reg.Invoke(context.Background(), command.Context{}, "artifact.delete", map[string]string{"artifact": pageArtifact})
	var ask *command.ConfirmError
	if !errors.As(err, &ask) || ask.Text() != "Delete “Usage”?\nIts versions are deleted. This cannot be undone." || ask.Label != "Delete artifact" {
		t.Fatalf("err = %v, want the question", err)
	}
	res, err := reg.Invoke(context.Background(), command.Context{}, "artifact.delete", map[string]string{"artifact": pageArtifact}, command.Confirmed(true))
	if err != nil {
		t.Fatal(err)
	}
	if out := res.JSON.(pageapi.ArtifactDeleted); !slices.Equal(out.Deleted, []string{"/wt/usage.html"}) || out.Left == nil || out.Versions != 3 {
		t.Errorf("JSON = %+v", out)
	}
	if !slices.Contains(arts.Did, "delete "+pageArtifact) {
		t.Errorf("did %q", arts.Did)
	}
}

// artifact.edit --version makes it current and says so; artifact.list --artifact lists the
// versions under it, the current one marked.
func TestArtifactVersionCurrent(t *testing.T) {
	arts := versioned()
	reg, _ := panelRegistryWith(t, &commandtest.Thread{}, panelDeps{artifacts: arts})
	res, err := reg.Invoke(context.Background(), command.Context{}, "artifact.edit", map[string]string{"artifact": pageArtifact, "version": "1"})
	if err != nil {
		t.Fatal(err)
	}
	if out := res.JSON.(pageapi.Artifact); out.Current != 1 || len(out.Versions) != 3 || out.Versions[0].ThreadID != "s-aaaaaaaaaaa1" {
		t.Errorf("JSON = %+v", out)
	}
	if !strings.HasPrefix(res.Message, "artifact "+pageArtifact+" is at version 1") {
		t.Errorf("message %q", res.Message)
	}
	_, err = reg.Invoke(context.Background(), command.Context{}, "artifact.edit", map[string]string{"artifact": pageArtifact, "version": "9"})
	if err == nil || !strings.Contains(err.Error(), "no version 9") {
		t.Errorf("a version it has not: %v", err)
	}
}

// artifact.open --version opens the kept file in a tab of its own, which no thread owns as a page.
func TestArtifactOpenVersion(t *testing.T) {
	arts := versioned()
	files := &commandtest.Files{Files: []string{"/wt/usage.html", "/kept/" + pageArtifact + "/1/0/usage.html"}}
	var shown []string
	reg, _ := panelRegistryWith(t, &commandtest.Thread{Current: richThread()}, panelDeps{files: files, artifacts: arts,
		pageShown: func(_ context.Context, id, path string) { shown = append(shown, id+" "+path) }})
	ctx := command.Context{ActiveThreadID: "s-aaaaaaaaaaa1"}
	if _, err := reg.Invoke(context.Background(), ctx, "artifact.open", map[string]string{"artifact": pageArtifact, "version": "1"}); err != nil {
		t.Fatal(err)
	}
	st := layoutOf(t, reg).Snapshot().State
	tb := st.OpenedTab("t-n1")
	if tb == nil {
		_, _, tb = st.FindTab("t-n1")
	}
	want := map[string]string{"path": "/kept/" + pageArtifact + "/1/0/usage.html", "project": "r1", "base": "/wt", "page": "1", "title": "Usage, version 1", "version": "1"}
	if tb == nil || !sameJSON(t, tb.Params, want) {
		t.Fatalf("tab = %+v, want %v", tb, want)
	}
	if len(shown) != 0 {
		t.Errorf("a kept version became a thread's page: %q", shown)
	}
	_, err := reg.Invoke(context.Background(), ctx, "artifact.open", map[string]string{"artifact": docArtifact, "version": "1"})
	if err == nil || !strings.Contains(err.Error(), "no version 1") {
		t.Errorf("a version of one never saved: %v", err)
	}
}

// page.open --browser opens the page through the daemon, needs no thread, and links it to one.
func TestPageOpenInBrowser(t *testing.T) {
	arts := someArtifacts()
	var opened []string
	reg, emit := panelRegistryWith(t, &commandtest.Thread{Current: richThread()}, panelDeps{artifacts: arts,
		pageInBrowser: func(_ context.Context, path string) (string, error) {
			opened = append(opened, path)
			return "http://g.localhost:1/usage.html", nil
		}})
	res, err := reg.Invoke(context.Background(), command.Context{}, "page.open", map[string]string{"path": "/wt/usage.html", "browser": "true"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Message != "opened /wt/usage.html in the browser at http://g.localhost:1/usage.html" || len(arts.Did) != 0 {
		t.Errorf("message %q, did %q", res.Message, arts.Did)
	}
	if _, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s-aaaaaaaaaaa1"}, "page.open", map[string]string{"path": "/wt/usage.html", "browser": "true"}); err != nil {
		t.Fatal(err)
	}
	if want := []string{"attach " + pageArtifact + " s-aaaaaaaaaaa1 open"}; !slices.Equal(arts.Did, want) || len(opened) != 2 {
		t.Errorf("did %q, want %q; opened %q", arts.Did, want, opened)
	}
	_, err = reg.Invoke(context.Background(), command.Context{}, "page.open", map[string]string{"path": "/wt/usage.html", "browser": "true", "title": "x"})
	checkItemErr(t, err, 0, "title")
	_, err = reg.Invoke(context.Background(), command.Context{}, "page.open", map[string]string{"path": "/wt/plan.md", "browser": "true"})
	checkItemErr(t, err, 0, "path")
	sameIntents(t, emit.Intents(), nil)
}
