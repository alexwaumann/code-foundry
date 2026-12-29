package pageop_test

import (
	"fmt"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// goes asks where a trusted file's navigation leads.
func goes(t *testing.T, m *plugin.Manager, name, args string) (plugin.ActionResult, error) {
	t.Helper()
	a, err := m.PageAct(name, args, "a file", "", plugin.Upfront{})
	if err != nil {
		return plugin.ActionResult{}, err
	}
	return a.Run(t.Context())
}

const onPR = `{"repo":"Owner/Repo","number":7`

// refuses is a navigation that leads nowhere, since its arguments are not valid.
func refuses(t *testing.T, m *plugin.Manager, name, args string) {
	t.Helper()
	if _, err := goes(t, m, name, args); plugin.ReadErrorCode(err) != pageapi.Invalid {
		t.Errorf("%s %s: %v, want invalid", name, args, err)
	}
}

func TestPullRequestTabArgs(t *testing.T) {
	m := manager(t, deps())
	for _, args := range []string{onPR + `,"url":"https://example.org"}`, `{"repo":"owner/repo","number":0}`, `{"repo":"owner/repo"}`, `{"repo":"a/..","number":7}`} {
		refuses(t, m, "pr.open", args)
	}
	for _, path := range []string{"../x", "/x", "a//b", "."} {
		refuses(t, m, "diff.open", fmt.Sprintf(`%s,"path":[%q]}`, onPR, path))
	}
	for _, mark := range []string{`"line":3`, `"path":["a"],"line":-1`, `"path":["a"],"line":3,"endLine":2`, `"path":["a"],"side":"base"`,
		`"path":["a"],"line":3,"side":"left"`, `"commit":"HEAD"`} {
		refuses(t, m, "diff.open", onPR+","+mark+"}")
	}
}

// Whatever is said to a thread, and which one, is between the user and the app.
func TestPullRequestToAThread(t *testing.T) {
	m := manager(t, deps())
	work := func(name, args string) plugin.ThreadWork {
		t.Helper()
		res, err := goes(t, m, name, args)
		if err != nil || res.Question == nil || res.Question.Thread == nil {
			t.Fatalf("%s %s: %+v %v", name, args, res, err)
		}
		if done, err := res.Question.Yes.Run(t.Context()); err != nil || done.Data != nil || done.Question != nil {
			t.Fatalf("%s %s then: %+v %v", name, args, done, err)
		}
		return *res.Question.Thread
	}
	for _, args := range []string{onPR + "}", onPR + `,"pick":true}`} {
		if got := work("thread.pr.link", args); got != (plugin.ThreadWork{Repo: "owner/repo", Number: 7, Operation: "link"}) {
			t.Errorf("link %s: %+v", args, got)
		}
	}
	for _, kind := range pageapi.PullRequestTaskKind("").Values() {
		if got := work("pr.task", onPR+`,"kind":"`+kind+`"}`); got != (plugin.ThreadWork{Repo: "owner/repo", Number: 7, Operation: "task", Task: kind}) {
			t.Errorf("%s: %+v", kind, got)
		}
	}
	// The user picks the thread: a page names none for a task, and says nothing to it. A link
	// names the one that the user picked in the page (internal/daemon/daemontest), by its whole
	// id and without pick.
	for _, field := range []string{"thread", "id", "question", "text", "caller"} {
		refuses(t, m, "pr.task", onPR+`,"kind":"ask","`+field+`":"other"}`)
		refuses(t, m, "thread.pr.link", onPR+`,"`+field+`":"other"}`)
	}
	for _, args := range []string{`,"thread":"s-1","pick":true}`, `,"thread":"1a2b"}`, `,"thread":"s-"}`, `,"thread":"s-1,s-2"}`, `,"thread":"s-1 "}`} {
		refuses(t, m, "thread.pr.link", onPR+args)
	}
	for _, args := range []string{"{}", onPR + "}", onPR + `,"kind":"send"}`, onPR + `,"kind":"checks","thread":"s-1"}`, onPR + `,"kind":"checks","pick":false}`} {
		refuses(t, m, "pr.task", args)
	}
	for _, args := range []string{onPR + `,"pick":false}`, onPR + `,"linked":false}`} {
		refuses(t, m, "thread.pr.link", args)
	}
}
