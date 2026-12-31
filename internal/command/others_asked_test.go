package command_test

import (
	"maps"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/command/commandtest"
)

// What these do is taken back as easily as it is done, so the user's own call (the window's, or a
// CLI that no thread runs) is not asked: the app says what happened, with the way back. Whoever
// else calls is still asked when ConfirmIf says so (TestOthersAreAsked).
var userNotAsked = map[string]map[string]any{
	"pr.close":           {"repo": "o/r", "number": int64(1), "closed": true},
	"pr.revert":          {"repo": "o/r", "number": int64(1)},
	"pr.auto-merge":      {"repo": "o/r", "number": int64(1), "method": "squash"},
	"thread.archive":     {"thread": "s5", "archived": true},
	"thread.restart":     {"thread": "s5"},
	"thread.unsubscribe": {"thread": "s5", "all": true, "shells": true},
	"skill.enable":       {"skill": "x", "enabled": false},
	"settings.set":       {"key": []string{"layout.threads_open_as"}, "value": []string{"panes"}},
}

func TestTheUsersOwnCallIsNotAsked(t *testing.T) {
	f := newFixture(t)
	ready := dictationSnapshot(v1.DictationState_DICTATION_STATE_READY, nil)
	dictation := newDictationRegistry(t, &commandtest.Dictation{Snapshot: ready}, ready, &commandtest.Emitter{})
	all := maps.Clone(userNotAsked)
	all["dictation.model.remove"] = map[string]any{}
	for name, args := range all {
		reg := f.reg
		if name == "dictation.model.remove" {
			reg = dictation
		}
		c, ok := reg.Get(name)
		if !ok || c.ConfirmIf == nil {
			t.Fatalf("%s: no command with a ConfirmIf", name)
		}
		for who, ctx := range map[string]command.Context{
			"the window": {Window: true, ActiveView: "thread", ActiveThreadID: "s5"},
			"the CLI":    {Origin: command.OriginCLI},
		} {
			if c.ConfirmIf(t.Context(), ctx, command.NewArgs(args)) {
				t.Errorf("%s by %s asks", name, who)
			}
		}
	}
}
