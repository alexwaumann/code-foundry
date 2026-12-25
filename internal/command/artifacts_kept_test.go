package command_test

import (
	"context"
	"slices"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
	"github.com/alexwaumann/code-foundry/internal/store/artifact"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const (
	emberThread  = "s-eeeeeeeeeee1"
	workerThread = "s-aaaaaaaaaaa1"
	embersPage   = "a-000000000004"
)

// embersArtifacts are someArtifacts with the document Ember's alone, and the page linked by Ember
// and a worker.
func embersArtifacts() *commandtest.Artifacts {
	arts := someArtifacts()
	arts.Residents = []string{emberThread}
	arts.Recs[1].Links = []artifact.Link{{ThreadID: emberThread, Source: artifact.Attached}}
	arts.Recs[0].Links = []artifact.Link{{ThreadID: emberThread, Source: artifact.Attached}, {ThreadID: workerThread, Source: artifact.Attached}}
	arts.Recs = append(arts.Recs, &artifact.Artifact{ID: embersPage, Kind: artifact.Page, FileTitle: "Ember's", Files: []string{"/wt/ember.html"},
		Links: []artifact.Link{{ThreadID: emberThread, Source: artifact.Attached}}})
	arts.Recs[1].Versions = []artifact.Version{{Number: 1, ThreadID: emberThread, Files: []artifact.VersionFile{{Name: "plan.md", SHA256: "x"}}}}
	arts.Recs[1].Current = 1
	return arts
}

// Ember's artifacts are Ember's: another thread, a page or a plugin is answered for one as for
// an artifact that does not exist, by every command; the user and Ember are not.
func TestEmbersArtifactsAreKept(t *testing.T) {
	agent := func(thread string) command.Context {
		return command.Context{ActiveThreadID: thread}.ByAgent(thread)
	}
	callers := []struct {
		name string
		ctx  command.Context
		kept bool
	}{
		{"another thread", agent(workerThread), true},
		{"a page", command.Context{ActiveThreadID: workerThread, Origin: command.OriginPage}, true},
		{"a plugin", command.Context{Origin: command.OriginPlugin}, true},
		{"Ember", agent(emberThread), false},
		{"the user", command.Context{Origin: command.OriginCLI}, false},
		{"the window", command.Context{Window: true}, false},
	}
	calls := []struct {
		name string
		args map[string]string
	}{
		{"artifact.edit", map[string]string{"artifact": docArtifact, "title": "Seen"}},
		{"artifact.save", map[string]string{"artifact": docArtifact}},
		{"artifact.save", map[string]string{"path": "/wt/plan.md"}},
		{"artifact.delete", map[string]string{"artifact": docArtifact}},
		{"artifact.open", map[string]string{"artifact": docArtifact}},
		{"artifact.open", map[string]string{"artifact": docArtifact, "version": "1"}},
		{"artifact.attach", map[string]string{"path": "/wt/plan.md", "thread": workerThread}},
		{"artifact.attach", map[string]string{"path": "/wt/new.md", "artifact": docArtifact, "thread": workerThread}},
		{"page.open", map[string]string{"path": "/wt/ember.html", "thread": workerThread}},
		{"page.open", map[string]string{"path": "/wt/ember.html", "browser": "true"}},
		{"thread.artifact.link", map[string]string{"artifact": docArtifact, "thread": workerThread}},
	}
	for _, c := range callers {
		for _, call := range calls {
			t.Run(c.name+" "+call.name, func(t *testing.T) {
				arts := embersArtifacts()
				reg, _ := panelRegistryWith(t, &commandtest.Thread{}, panelDeps{artifacts: arts, files: &commandtest.Files{Files: []string{"/wt/plan.md", "/wt/usage.html", "/wt/ember.html", "/wt/new.md", "/kept/" + docArtifact + "/1/0/plan.md"}}, pageInBrowser: func(context.Context, string) (string, error) { return "http://page", nil }})
				_, err := reg.Invoke(context.Background(), c.ctx, call.name, call.args, command.Confirmed(true))
				if c.kept {
					if connect.CodeOf(err) != connect.CodeNotFound {
						t.Errorf("err = %v, want not found", err)
					}
					if len(arts.Did) > 0 {
						t.Errorf("did %q, want nothing", arts.Did)
					}
				} else if connect.CodeOf(err) == connect.CodeNotFound {
					t.Errorf("err = %v, want it found", err)
				}
			})
		}
	}
}

// What another thread is shown of an artifact that a worker links as well leaves Ember out, and
// once Ember hands its artifact to a worker, the worker has it.
func TestEmbersArtifactsShownAndHanded(t *testing.T) {
	ctx := context.Background()
	arts := embersArtifacts()
	reg, _ := panelRegistryWith(t, &commandtest.Thread{}, panelDeps{artifacts: arts})
	worker := command.Context{ActiveThreadID: workerThread}.ByAgent(workerThread)
	ember := command.Context{ActiveThreadID: emberThread}.ByAgent(emberThread)

	res, err := reg.Invoke(ctx, worker, "artifact.edit", map[string]string{"artifact": pageArtifact, "title": "Usage"})
	if err != nil {
		t.Fatal(err)
	}
	if links := threadsOf(res.JSON.(pageapi.Artifact)); !slices.Equal(links, []string{workerThread}) {
		t.Errorf("the worker is shown links %q, want its own alone", links)
	}
	res, err = reg.Invoke(ctx, ember, "artifact.edit", map[string]string{"artifact": pageArtifact, "title": "Usage"})
	if err != nil {
		t.Fatal(err)
	}
	if links := threadsOf(res.JSON.(pageapi.Artifact)); !slices.Equal(links, []string{emberThread, workerThread}) {
		t.Errorf("Ember is shown links %q, want both", links)
	}

	if _, err := reg.Invoke(ctx, ember, "thread.artifact.link", map[string]string{"artifact": docArtifact, "thread": workerThread}); err != nil {
		t.Fatalf("Ember hands its artifact to a worker: %v", err)
	}
	res, err = reg.Invoke(ctx, worker, "artifact.edit", map[string]string{"artifact": docArtifact, "title": "The plan"})
	if err != nil {
		t.Fatalf("the worker has it then: %v", err)
	}
	if links := threadsOf(res.JSON.(pageapi.Artifact)); !slices.Equal(links, []string{workerThread}) {
		t.Errorf("the worker is shown links %q, want its own alone", links)
	}
}

func threadsOf(a pageapi.Artifact) (ids []string) {
	for _, l := range a.Threads {
		ids = append(ids, l.ThreadID)
	}
	return ids
}

// Taking a saved artifact that only Ember links out of the library keeps it, as Ember's: another
// thread is not asked about a delete, and is told that it is not listed for it any more.
func TestEmbersSavedArtifactTakenOut(t *testing.T) {
	ctx := context.Background()
	arts := embersArtifacts()
	arts.Recs[1].Saved = true
	reg, _ := panelRegistryWith(t, &commandtest.Thread{}, panelDeps{artifacts: arts})
	worker := command.Context{ActiveThreadID: workerThread}.ByAgent(workerThread)
	res, err := reg.Invoke(ctx, worker, "artifact.save", map[string]string{"artifact": docArtifact, "saved": "false"})
	if err != nil {
		t.Fatalf("asked or refused: %v", err)
	}
	if want := "took artifact " + docArtifact + " out of the library: it is not listed for you any more"; res.Message != want {
		t.Errorf("message %q, want %q", res.Message, want)
	}
	if out := res.JSON.(pageapi.Artifact); out.Saved || len(out.Threads) != 0 {
		t.Errorf("JSON = %+v", out)
	}
	if a, err := arts.Get(docArtifact); err != nil || !a.LinkedBy(emberThread) {
		t.Errorf("Ember's artifact: %+v, %v", a, err)
	}
	if _, err := reg.Invoke(ctx, worker, "artifact.edit", map[string]string{"artifact": docArtifact, "title": "x"}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("after: %v, want it kept", err)
	}
}
