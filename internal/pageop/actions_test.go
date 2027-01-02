package pageop_test

import (
	"strings"
	"testing"
	"testing/synctest"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/action/actiontest"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// A page follows a project's actions and one run from its start until it is forgotten, and
// hears nothing of another project's.
func TestActionsAreFollowed(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		git, acts := projecttest.NewGitStatuses(d.Bus), actiontest.New(d.Bus)
		d.Git, d.Actions = git, acts
		git.Set("p", project.GitStatus{})
		git.Set("q", project.GitStatus{})
		create := func(projectID, name string) action.Action {
			a, err := acts.Create(t.Context(), action.CreateOptions{ProjectID: projectID, Name: name, Command: "make " + name})
			if err != nil {
				t.Fatal(err)
			}
			return a
		}
		run := func(a action.Action, thread string) action.Run {
			r, err := acts.Run(t.Context(), action.RunOptions{Action: a.ID, ThreadID: thread, Worktree: "/w"})
			if err != nil {
				t.Fatal(err)
			}
			return r
		}
		build, serve := create("p", "build"), create("p", "serve")
		other := create("q", "other")
		r := run(build, "t-1")
		f := follow(t, d, map[string]string{
			"action.list": `{"project":"p"}`, "action.list#serve": `{"action":"` + serve.ID + `"}`,
			"action.runs": `{"project":"p"}`, "action.runs#one": `{"run":"` + r.ID + `"}`, "action.output": `{"run":"` + r.ID + `","limit":4}`,
		})
		first := f.want("at first", map[string][]string{
			"action.list":       {`"name":"build"`, `"icon":"play"`, `"lastRun":{"runId":"` + r.ID + `"`, `"name":"serve"`},
			"action.list#serve": {`"name":"serve"`, `"position":1`},
			"action.runs":       {`"state":"running"`, `"ports":[]`, `"worktreePath":"/w"`},
			"action.runs#one":   {`"mode":"background"`, `"trigger":"user"`},
			"action.output":     {`{"text":"","start":0,"end":0}`},
		})
		if strings.Contains(first["action.list"], "other") || strings.Contains(first["action.list#serve"], "lastRun") || strings.Contains(first["action.runs#one"], "exitCode") {
			t.Errorf("too much: %v", first)
		}

		run(other, "t-1")
		create("q", "another")
		f.want("another project's", nil)
		_ = acts.Print(r.ID, "one two")
		f.want("it printed", map[string][]string{"action.output": {`{"text":" two","start":3,"end":7,"before":3}`}})
		_ = acts.Finish(r.ID, 2, "one two")
		f.want("it ended", map[string][]string{"action.runs": {`"exitCode":2`}, "action.runs#one": {`"state":"failed","exitCode":2`, `"endedAt":"`}, "action.output": {`"exitCode":2`}})
		run(serve, "t-2")
		f.want("an action ran in another thread", map[string][]string{
			"action.list": {`"threadId":"t-2"`}, "action.list#serve": {`"lastRun":{`}, "action.runs": {`"actionName":"serve"`},
		})
		_ = acts.Delete(t.Context(), build.ID)
		f.want("an action is deleted", map[string][]string{"action.list": nil})
		acts.Forget(r.ID)
		f.want("the run is forgotten", map[string][]string{
			"action.runs": nil, "action.runs#one": {"not-found: "}, "action.output": {"not-found: "},
		})
		git.Remove("p")
		bus.Publish[project.Event](d.Bus, project.ProjectRemoved{ID: "p"})
		f.want("the project is gone", map[string][]string{"action.list": {"not-found: "}, "action.runs": {"not-found: "}})
	})
}

// A thread's action card offers the action that the user last ran there: lastRun can be of one
// thread, and of the runs that somebody started.
func TestActionListLastRunOf(t *testing.T) {
	d := deps()
	git, acts := projecttest.NewGitStatuses(d.Bus), actiontest.New(d.Bus)
	d.Git, d.Actions = git, acts
	git.Set("p", project.GitStatus{})
	ids := map[string]string{}
	for _, name := range []string{"build", "serve"} {
		a, err := acts.Create(t.Context(), action.CreateOptions{ProjectID: "p", Name: name, Command: "make " + name})
		if err != nil {
			t.Fatal(err)
		}
		ids[name] = a.ID
	}
	run := func(name, thread string) string {
		r, err := acts.Run(t.Context(), action.RunOptions{Action: ids[name], ThreadID: thread})
		if err != nil {
			t.Fatal(err)
		}
		return r.ID
	}
	inT1, inT2, setup := run("build", "t-1"), run("build", "t-2"), run("serve", "t-1")
	acts.SetTrigger(setup, action.TriggerWorktreeCreate)
	m := manager(t, d)
	for _, tt := range []struct{ args, build, serve string }{
		{`{"project":"p"}`, inT2, setup},
		{`{"project":"p","thread":"t-1"}`, inT1, setup},
		{`{"project":"p","trigger":"user"}`, inT2, ""},
		{`{"project":"p","thread":"t-1","trigger":"user"}`, inT1, ""},
		{`{"project":"p","thread":"t-3"}`, "", ""},
	} {
		got := map[string]string{}
		for _, a := range read[pageapi.ActionListResult](t, m, "action.list", tt.args).Items {
			if a.LastRun != nil {
				got[a.Name] = a.LastRun.RunID
			}
		}
		if got["build"] != tt.build || got["serve"] != tt.serve {
			t.Errorf("%s: last runs %v, want build %q serve %q", tt.args, got, tt.build, tt.serve)
		}
	}
}

func TestActionReadsThatFail(t *testing.T) {
	d := deps()
	acts := actiontest.New(d.Bus)
	d.Actions = acts
	a, err := acts.Create(t.Context(), action.CreateOptions{ProjectID: "p", Name: "serve", Command: "serve"})
	if err != nil {
		t.Fatal(err)
	}
	r, err := acts.Run(t.Context(), action.RunOptions{Action: a.ID, Worktree: "/w", Mode: action.ModeTerminal})
	if err != nil {
		t.Fatal(err)
	}
	m := manager(t, d)
	for _, tc := range []struct{ op, args, want string }{
		{"action.list", `{"project":"nope"}`, `not-found: no project with the id "nope"`},
		{"action.list", `{"action":"nope"}`, `not-found: no action with the id "nope"`},
		{"action.output", `{"run":"r","limit":65537}`, "invalid: invalid argument: limit is at most 65536"},
		{"action.runs", `{"project":"nope"}`, `not-found: no project with the id "nope"`},
		{"action.runs", `{"run":"nope"}`, `not-found: no run with the id "nope"`},
		{"action.output", `{"run":"nope"}`, `not-found: not found: no run "nope" (code-foundry action runs)`},
		{"action.output", `{"run":"` + r.ID + `"}`, `not-applicable: the run prints to its terminal: read terminal.text with the id "` + r.TerminalID + `"`},
	} {
		if got := told(m.ReadArtifactResource(t.Context(), tc.op, tc.args)); got != tc.want {
			t.Errorf("%s %s: %s, want %s", tc.op, tc.args, got, tc.want)
		}
	}
}
