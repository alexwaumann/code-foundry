package plugin_test

import (
	"context"
	"errors"
	"maps"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// calls records what reaches the registry and runs nothing.
type calls struct {
	plugin.CommandHost
	uctx   command.Context
	name   string
	args   map[string]string
	result command.Result
}

func (c *calls) Invoke(_ context.Context, uctx command.Context, name string, raw map[string]string, _ ...command.InvokeOption) (command.Result, error) {
	c.uctx, c.name, c.args = uctx, name, raw
	return c.result, nil
}

// What a trusted HTML file's action asks of the command of its name.
func TestArtifactActions(t *testing.T) {
	e := newEnv(t, func(o *plugin.Options) { o.Providers = appActions(t) })
	reg := &calls{CommandHost: e.reg}
	e.opts.Commands = reg
	m := e.start()
	const target = `{"repo":"ORG/repo","number":7`
	sha := strings.Repeat("a", 40)
	pr := func(more map[string]string) map[string]string {
		out := map[string]string{"repo": "org/repo", "number": "7"}
		maps.Copy(out, more)
		return out
	}
	tried := map[string]bool{}
	for _, tc := range []struct {
		name, raw string
		args      map[string]string
	}{
		{"thread.pin", `{"thread":"s-abc","pinned":false}`, map[string]string{"thread": "s-abc", "pinned": "false"}},
		{"thread.rename", `{"thread":"s-abc","name":"New name"}`, map[string]string{"thread": "s-abc", "name": "New name"}},
		// Without archived the command archives; false unarchives.
		{"thread.archive", `{"thread":"s-abc"}`, map[string]string{"thread": "s-abc"}},
		{"thread.archive", `{"thread":"s-abc","archived":false}`, map[string]string{"thread": "s-abc", "archived": "false"}},
		{"composer.stage", `{"text":" a\n","thread":"s-abc"}`, map[string]string{"text": " a\n", "thread": "s-abc"}},
		// A question's notice is an object, which the command takes as an argument for each member.
		{"dialog.show", `{"title":"Save?","notice":{"tone":"warning","text":"Not pushed."},"buttons":[{"id":"save","label":"Save"}],"position":"center","dismissOnEscape":false}`,
			map[string]string{"title": "Save?", "notice-tone": "warning", "notice-text": "Not pushed.", "buttons": `[{"id":"save","label":"Save"}]`, "position": "center", "dismiss-on-escape": "false"}},
		{"terminal.new", "{}", map[string]string{"focus": "true"}},
		{"terminal.new", `{"run":"make","focus":false}`, map[string]string{"run": "make", "focus": "false"}},
		{"terminal.new", `{"thread":"s-abc","cwd":"/w/lib"}`, map[string]string{"thread": "s-abc", "cwd": "/w/lib", "focus": "true"}},
		{"pr.review", target + `,"head":"` + sha + `","verdict":"approve"}`, pr(map[string]string{"head": sha, "verdict": "approve"})},
		{"pr.review", target + `,"head":"` + sha + `","verdict":"comment","body":" <why> "}`, pr(map[string]string{"head": sha, "verdict": "comment", "body": "<why>"})},
		{"pr.comment", target + `,"body":"A comment"}`, pr(map[string]string{"body": "A comment"})},
		{"pr.request-review", target + `,"kind":"user","login":"ada","requested":true}`, pr(map[string]string{"kind": "user", "login": "ada", "requested": "true"})},
		// Left out is not false: the command asks for the review.
		{"pr.request-review", target + `,"login":"ada","kind":""}`, pr(map[string]string{"login": "ada"})},
		{"pr.request-review", target + `,"login":"ada","requested":false}`, pr(map[string]string{"login": "ada", "requested": "false"})},
		// Left out closes, and marks as a draft; false reopens, and marks as ready.
		{"pr.close", target + "}", pr(nil)}, {"pr.close", target + `,"closed":false}`, pr(map[string]string{"closed": "false"})},
		{"pr.draft", target + "}", pr(nil)}, {"pr.draft", target + `,"draft":false}`, pr(map[string]string{"draft": "false"})},
		{"pr.revert", target + "}", pr(nil)},
		{"pr.checkbox", target + `,"index":0,"text":"","checked":false}`, pr(map[string]string{"index": "0", "checked": "false"})},
		{"pr.merge", target + `,"head":"` + sha + `","method":"merge","deleteBranch":false}`, pr(map[string]string{"head": sha, "method": "merge"})},
		{"pr.merge", target + `,"head":"` + sha + `","method":"merge","deleteBranch":true}`, pr(map[string]string{"head": sha, "method": "merge", "delete-branch": "true"})},
		{"pr.auto-merge", target + `,"head":"` + sha + `","method":"squash"}`, pr(map[string]string{"head": sha, "method": "squash"})},
		{"pr.auto-merge", target + `,"on":false}`, pr(map[string]string{"on": "false"})},
		// Left out keeps the text, and empty takes it away.
		{"artifact.edit", `{"artifact":"a-1","title":"The plan","icon":""}`, map[string]string{"artifact": "a-1", "title": "The plan", "icon": ""}},
		{"artifact.edit", `{"artifact":"a-1","version":2}`, map[string]string{"artifact": "a-1", "version": "2"}},
		// Left out saves; false takes it out.
		{"artifact.save", `{"artifact":"a-1"}`, map[string]string{"artifact": "a-1"}},
		{"artifact.save", `{"path":"/w/plan.md","saved":false}`, map[string]string{"path": "/w/plan.md", "saved": "false"}},
		{"artifact.delete", `{"artifact":"a-1"}`, map[string]string{"artifact": "a-1"}},
		{"thread.artifact.link", `{"thread":"s-abc","artifact":"a-1"}`, map[string]string{"thread": "s-abc", "artifact": "a-1"}},
		{"thread.artifact.link", `{"thread":"s-abc","artifact":"a-1","linked":false}`, map[string]string{"thread": "s-abc", "artifact": "a-1", "linked": "false"}},
		// An empty text is a value, an empty file; bytes go as base64. The path is made absolute.
		{"file.write", `{"path":"a.txt","base":"/w","text":"","etag":"e1"}`, map[string]string{"path": "/w/a.txt", "text": "", "etag": "e1"}},
		{"file.write", `{"path":"/w/a.bin","contents":"AAE=","create":true}`, map[string]string{"path": "/w/a.bin", "contents": "AAE=", "create": "true"}},
		// Those written from their commands (pageop.CommandActions) pass on what is given, a
		// list one value on each line, and leave out what is not.
		{"workspace.new", `{"name":"Both","projects":["web","api"]}`, map[string]string{"name": "Both", "projects": "web\napi"}},
		{"worktree.delete", `{"worktree":"/w/side","deleteBranch":false}`, map[string]string{"worktree": "/w/side", "delete-branch": "false"}},
		{"action.edit", `{"action":"Say","position":0}`, map[string]string{"action": "Say", "position": "0"}},
		// What a plugin's view is asked nothing for, an HTML page is: it runs as a page,
		// whatever it says, and the command asks the page what it asks the page's thread.
		{"skill.install", `{"skill":"pdf"}`, map[string]string{"skill": "pdf"}},
		{"settings.set", `{"key":["dictation.enabled"],"value":["true"]}`, map[string]string{"key": "dictation.enabled", "value": "true"}},
		{"theme.delete", `{"theme":"mine"}`, map[string]string{"theme": "mine"}},
		// What a plugin's page may not (frontend_rest_test.go), an HTML page may, asked as its
		// thread is: type into a shell, and bring in, start or remove a plugin.
		{"terminal.send", `{"terminal":"t-1","run":"make"}`, map[string]string{"terminal": "t-1", "run": "make"}},
		{"terminal.quick", `{"thread":"s-abc","run":"make"}`, map[string]string{"thread": "s-abc", "run": "make", "focus": "true"}},
		{"plugin.install", `{"ref":"/w/demo","enable":true}`, map[string]string{"ref": "/w/demo", "enable": "true"}},
		{"plugin.enable", `{"plugin":"demo"}`, map[string]string{"plugin": "demo"}},
	} {
		tried[tc.name] = true
		a, err := m.PageAct(tc.name, tc.raw, "a file", "", plugin.Upfront{})
		if err != nil {
			t.Errorf("%s %s: %v", tc.name, tc.raw, err)
			continue
		}
		if _, err := a.Run(t.Context()); err != nil {
			t.Errorf("%s: %v", tc.name, err)
		}
		// The page's click started the act: it may open the app's dialogs.
		if reg.name != tc.name || !maps.Equal(reg.args, tc.args) || reg.uctx != (command.Context{Origin: command.OriginPage, AfterClick: true}) {
			t.Errorf("%s %s ran %s %v as %+v, want %v", tc.name, tc.raw, reg.name, reg.args, reg.uctx, tc.args)
		}
	}
	// These are no commands. Their own tests are in internal/pageop, and plugin.menu.run's in
	// menus_internal_test.go.
	for _, name := range []string{"file.open-in", "url.open", "plugin.menu.run"} {
		tried[name] = true
	}
	for _, op := range pageapi.Operations() {
		if op.Kind == pageapi.Action && plugin.ArtifactAction(op.Name) && !tried[op.Name] && !pageop.CommandActions[op.Name] {
			t.Errorf("%s is not among these tests", op.Name)
		}
	}
	reg.name = ""
	for _, tc := range []struct{ name, raw string }{
		{"pr.list", "{}"}, {"pr.task", "{}"}, {"thread.list", `{"thread":["s-abc"]}`}, {"terminal.new", `{"cwd":"lib"}`}, {"plugin.new", `{"name":"mine"}`}, {"thread.remove", `{"thread":"s-abc"}`},
		{"plugin.act", `{"plugin":"demo"}`}, {"plugin.open", `{"view":"main"}`}, {"terminal.new", `{"key":"a"}`}, {"pr.merge ", target + "}"},
		{"thread.pin", `{"pinned":true}`}, {"thread.pin", `{"thread":"suffix","pinned":true}`}, {"thread.pin", `{"thread":"s-a,s-b","pinned":true}`},
		{"thread.archive", `{"thread":"s-a,s-b"}`},
		// No page says who it is: the window does.
		{"skill.install", `{"skill":"pdf","origin":"plugin"}`}, {"settings.set", `{"key":["a"],"value":["b"],"plugin":"demo"}`},
		// What an older page sends whose commit is no longer where it looks: JSON has no undefined.
		{"pr.merge", target + `,"method":"merge"}`}, {"pr.auto-merge", target + `,"method":"merge"}`},
		{"pr.review", target + `,"verdict":"approve"}`}, {"pr.review", target + `,"verdict":"comment","body":"Nice"}`},
		{"pr.comment", target + `,"body":true}`},
		{"pr.revert", target + `,"confirmed":true}`}, {"pr.close", `{"repo":"org/repo","number":0}`}, {"pr.close", `{"repo":"","number":7}`}, {"pr.close", `{"number":7}`},
	} {
		if _, err := m.PageAct(tc.name, tc.raw, "a file", "", plugin.Upfront{}); !errors.Is(err, plugin.ErrInvalidArgument) {
			t.Errorf("%s %s: %v", tc.name, tc.raw, err)
		}
	}
	if reg.name != "" {
		t.Errorf("a refused action ran %s", reg.name)
	}
}
