package command_test

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const (
	pageArtifact  = "a-000000000001"
	docArtifact   = "a-000000000002"
	imageArtifact = "a-000000000003"
)

func someArtifacts() *commandtest.Artifacts {
	return &commandtest.Artifacts{Recs: []*artifact.Artifact{
		{ID: pageArtifact, Kind: artifact.Page, GivenTitle: "Usage", Files: []string{"/wt/usage.html"}},
		{ID: docArtifact, Kind: artifact.Document, FileTitle: "The plan", Files: []string{"/wt/plan.md"}},
		{ID: imageArtifact, Kind: artifact.Images, FileTitle: "2 images", Files: []string{"/wt/a.png", "/wt/gone.png"}},
	}}
}

// artifact.open: the tab of each kind, for the caller's thread, which links it, or for none.
func TestArtifactOpen(t *testing.T) {
	inThread := command.Context{ActiveThreadID: "s-aaaaaaaaaaa1"}
	inApp := command.Context{ActiveThreadID: "s-aaaaaaaaaaa1", Window: true, ActiveView: "thread"}
	tests := []struct {
		name       string
		ctx        command.Context
		artifact   string
		wantKind   string
		wantParams map[string]string
		wantLink   string
		code       connect.Code
	}{
		{name: "a page by a thread", ctx: inThread, artifact: pageArtifact, wantKind: "file", wantLink: "open",
			wantParams: map[string]string{"path": "/wt/usage.html", "project": "r1", "base": "/wt", "page": "1", "title": "Usage"}},
		{name: "a document by the user, the end of its id", ctx: inApp, artifact: "0002", wantKind: "file", wantLink: "user",
			wantParams: map[string]string{"path": "/wt/plan.md", "project": "r1", "base": "/wt"}},
		{name: "images, one of them gone, of no thread", artifact: imageArtifact, wantKind: "gallery",
			wantParams: map[string]string{"title": "2 images", "artifact": imageArtifact, "project": "", "base": "/wt",
				"images": `[{"path":"/wt/a.png","stamp":1752000000000},{"path":"/wt/gone.png"}]`}},
		{name: "none of that id", artifact: "a-00000000000f", code: connect.CodeNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			arts := someArtifacts()
			files := &commandtest.Files{Files: []string{"/wt/usage.html", "/wt/plan.md", "/wt/a.png"}, Mime: map[string]string{"/wt/a.png": "image/png"}, Modified: map[string]int64{"/wt/a.png": 1752000000000}}
			var shown []string
			reg, emit := panelRegistryWith(t, &commandtest.Thread{Current: richThread()}, panelDeps{files: files, artifacts: arts,
				pageShown: func(_ context.Context, id, path string) { shown = append(shown, id+" "+path) }})
			res, err := reg.Invoke(context.Background(), tt.ctx, "artifact.open", map[string]string{"artifact": tt.artifact})
			if checkItemErr(t, err, tt.code, "") {
				openedNothing(t, reg, emit)
				return
			}
			if want := (pageapi.NavigationResult{Focused: tt.wantLink != "open"}); res.JSON != want {
				t.Errorf("JSON = %+v, want %+v", res.JSON, want)
			}
			st := layoutOf(t, reg).Snapshot().State
			tb := st.OpenedTab("t-n1") // of a thread whose own tab the test has not on screen
			if tb == nil {
				_, _, tb = st.FindTab("t-n1")
			}
			if tb == nil || tb.Kind != tt.wantKind || tb.Thread != tt.ctx.ActiveThreadID || !sameJSON(t, tb.Params, tt.wantParams) {
				t.Fatalf("tab = %+v, want a %s with %v", tb, tt.wantKind, tt.wantParams)
			}
			var want []string
			if tt.wantLink != "" {
				want = []string{"link " + arts.Recs[slices.IndexFunc(arts.Recs, func(a *artifact.Artifact) bool { return strings.HasSuffix(a.ID, tt.artifact) })].ID + " s-aaaaaaaaaaa1 " + tt.wantLink + " true"}
			}
			if !slices.Equal(arts.Did, want) {
				t.Errorf("did %q, want %q", arts.Did, want)
			}
			if (len(shown) > 0) != (tt.artifact == pageArtifact) {
				t.Errorf("shown pages: %q", shown)
			}
		})
	}
}

func sameJSON(t *testing.T, a, b any) bool {
	t.Helper()
	ja, err := json.Marshal(a)
	if err != nil {
		t.Fatal(err)
	}
	jb, err := json.Marshal(b)
	if err != nil {
		t.Fatal(err)
	}
	return string(ja) == string(jb)
}

// page.open makes the page an artifact, and view.open.file links what is one already.
func TestOpeningAFileLinksIt(t *testing.T) {
	inThread, inApp := command.Context{ActiveThreadID: "s-aaaaaaaaaaa1"}, command.Context{ActiveThreadID: "s-aaaaaaaaaaa1", Window: true, ActiveView: "thread"}
	for _, tt := range []struct {
		name, verb, path string
		ctx              command.Context
		want             []string
	}{
		{"a thread's page", "page.open", "/wt/new.html", inThread, []string{"attach a-4 s-aaaaaaaaaaa1 open"}},
		{"the user's page", "page.open", "/wt/usage.html", inApp, []string{"attach " + pageArtifact + " s-aaaaaaaaaaa1 user"}},
		{"a file", "view.open.file", "/wt/plan.md", inThread, []string{"opened /wt/plan.md s-aaaaaaaaaaa1 open"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			arts := someArtifacts()
			reg, _ := panelRegistryWith(t, &commandtest.Thread{Current: richThread()}, panelDeps{files: &commandtest.Files{Files: []string{tt.path}}, artifacts: arts})
			if _, err := reg.Invoke(context.Background(), tt.ctx, tt.verb, map[string]string{"path": tt.path}); err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(arts.Did, tt.want) {
				t.Errorf("did %q, want %q", arts.Did, tt.want)
			}
		})
	}
}

// artifact.edit changes what is given, "" too, and refuses a call without anything.
func TestArtifactEdit(t *testing.T) {
	arts := someArtifacts()
	arts.Recs[0].Description, arts.Recs[0].Icon = "Of the week", "chart"
	reg, _ := panelRegistryWith(t, &commandtest.Thread{}, panelDeps{artifacts: arts})
	res, err := reg.Invoke(context.Background(), command.Context{}, "artifact.edit", map[string]string{"artifact": pageArtifact, "title": "Cost", "description": ""})
	if err != nil {
		t.Fatal(err)
	}
	if out := res.JSON.(pageapi.Artifact); out.Title != "Cost" || out.Description != "" || out.Icon != "chart" {
		t.Errorf("JSON = %+v", out)
	}
	_, err = reg.Invoke(context.Background(), command.Context{}, "artifact.edit", map[string]string{"artifact": pageArtifact})
	checkItemErr(t, err, 0, "title")
}

// thread.artifact.link links, takes off, and says when that is how it was.
func TestThreadArtifactLink(t *testing.T) {
	arts := someArtifacts()
	reg, _ := panelRegistryWith(t, &commandtest.Thread{Current: richThread()}, panelDeps{artifacts: arts})
	for _, tt := range []struct {
		linked, changed bool
		msg             string
	}{
		{true, true, "linked artifact a-000000000001 to thread s-aaaaaaaaaaa1"},
		{true, false, "artifact a-000000000001 is linked to thread s-aaaaaaaaaaa1 already"},
		{false, true, "took artifact a-000000000001 off thread s-aaaaaaaaaaa1"},
		{false, false, "artifact a-000000000001 is not linked to thread s-aaaaaaaaaaa1"},
	} {
		args := map[string]string{"artifact": pageArtifact}
		if !tt.linked {
			args["linked"] = "false"
		}
		res, err := reg.Invoke(context.Background(), command.Context{ActiveThreadID: "s-aaaaaaaaaaa1"}, "thread.artifact.link", args)
		if err != nil {
			t.Fatal(err)
		}
		out := res.JSON.(pageapi.ThreadArtifactLinked)
		if res.Message != tt.msg || out.Changed != tt.changed || out.ThreadID != "s-aaaaaaaaaaa1" || (len(out.Artifact.Threads) == 1) != tt.linked {
			t.Errorf("linked %t: message %q, JSON %+v", tt.linked, res.Message, out)
		}
	}
	_, err := reg.Invoke(context.Background(), command.Context{}, "thread.artifact.link", map[string]string{"artifact": pageArtifact})
	checkItemErr(t, err, 0, "thread")
}
