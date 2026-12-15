package plugin_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

func TestArtifactActionCatalog(t *testing.T) {
	r := command.NewRegistry()
	if err := command.RegisterThreadLifecycle(r, nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := command.RegisterPullRequest(r, nil, nil); err != nil {
		t.Fatal(err)
	}
	const target = `{"repo":"ORG/repo","number":7`
	sha := strings.Repeat("a", 40)
	for _, tc := range []struct{ name, raw string }{
		{"thread.pin", `{"id":"s-abc","pinned":false}`},
		{"thread.rename", `{"id":"s-abc","name":"New name"}`},
		{"thread.archive", `{"id":"s-abc"}`},
		{"pr.refresh", target + "}"},
		{"pr.review", target + `,"verdict":"approve"}`},
		{"pr.comment", target + `,"body":"A comment"}`},
		{"pr.review.request", target + `,"kind":"user","login":"alex","requested":true}`},
		{"pr.close", target + "}"}, {"pr.reopen", target + "}"},
		{"pr.draft", target + "}"}, {"pr.ready", target + "}"},
		{"pr.revert", target + "}"},
		{"pr.checkbox", target + `,"index":0,"text":"task","checked":true}`},
		{"pr.merge", target + `,"headSha":"` + sha + `","method":"merge","deleteBranch":false}`},
		{"pr.auto-merge", target + `,"headSha":"` + sha + `","method":"squash"}`},
		{"pr.auto-merge", target + `,"off":true}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if !plugin.ArtifactAction(tc.name) {
				t.Fatal("refused")
			}
			cmd, ok := r.Get(tc.name)
			if !ok {
				t.Fatal("command missing")
			}
			args, err := plugin.ArtifactActionArgs(cmd, tc.raw)
			if err != nil {
				t.Fatal(err)
			}
			if strings.HasPrefix(tc.name, "pr.") && (args["repo-slug"] != "org/repo" || args["number"] != "7") {
				t.Fatalf("target %+v", args)
			}
			if tc.name == "thread.archive" && args["archived"] != "true" {
				t.Fatal("archive must never toggle")
			}
		})
	}
	for _, name := range []string{"pr.viewer", "pr.thread.ask", "thread.get", "terminal.new", "thread.remove", "plugin.enable", "surface.open", "companion.open", "pr.merge "} {
		if plugin.ArtifactAction(name) {
			t.Errorf("admitted %s", name)
		}
	}
	for _, tc := range []struct{ name, raw string }{
		{"thread.pin", `{"id":"s-abc"}`}, {"thread.pin", `{"id":"suffix","pinned":true}`},
		{"thread.archive", `{"id":"s-abc","archived":false}`}, {"thread.archive", `{"ids":"s-a,s-b"}`},
		{"pr.merge", target + `,"method":"merge"}`}, {"pr.comment", target + `,"body":true}`},
		{"pr.revert", target + `,"confirmed":true}`}, {"pr.close", `{"repo":"org/repo","number":0}`},
	} {
		cmd, _ := r.Get(tc.name)
		if _, err := plugin.ArtifactActionArgs(cmd, tc.raw); !errors.Is(err, plugin.ErrInvalidArgument) {
			t.Errorf("accepted %s %s", tc.name, tc.raw)
		}
	}
	res := command.Result{JSON: map[string]any{"merged": true, "branchDeleted": false, "private": "value"}}
	if got := plugin.ArtifactActionData("pr.merge", res); got != `{"merged":true,"branchDeleted":false}` {
		t.Fatal(got)
	}
	if got := plugin.ArtifactActionData("pr.merge", command.Result{}); got != "null" {
		t.Fatal(got)
	}
}
