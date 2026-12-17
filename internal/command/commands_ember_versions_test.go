package command_test

import (
	"fmt"
	"strings"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func TestEmberVersionCommands(t *testing.T) {
	f := newEmberFixture(t)
	f.invoke(t, "ember.enable", nil)
	resident := command.Context{Origin: command.OriginCLI, ActiveThreadID: f.store.Snapshot().Status.ThreadID}
	f.threads.Put(thread.Thread{ID: "s-work", Name: "Notes"})
	task := f.invoke(t, "ember.task.add", map[string]string{"title": "Release", "thread": "s-work"}).JSON.(pageapi.EmberTaskSummary)
	id := map[string]string{"id": task.ID}
	first := f.invoke(t, "ember.task.done", map[string]string{"id": task.ID, "outcome": "One"}).JSON.(pageapi.EmberTaskSummary)
	receipt := fmt.Sprintf("%s@%d", first.ID, first.UpdatedAt.UnixMilli())
	args := map[string]string{"receipt": receipt}
	for _, c := range []command.Context{{Origin: command.OriginPage, ActiveThreadID: resident.ActiveThreadID}, {Origin: command.OriginPlugin}, {Origin: command.OriginCLI, ActiveThreadID: "s-work"}} {
		for name, a := range map[string]map[string]string{"ember.task.versions": id, "ember.task.revise": args} {
			if _, err := f.reg.Invoke(t.Context(), c, name, a); connect.CodeOf(err) != connect.CodePermissionDenied {
				t.Errorf("%+v %s: %v", c, name, err)
			}
		}
	}
	res, err := f.reg.Invoke(t.Context(), resident, "ember.task.versions", id)
	if err != nil || !strings.Contains(res.Message, receipt) {
		t.Fatalf("versions: %+v %v", res, err)
	}
	res, err = f.reg.Invoke(t.Context(), resident, "ember.task.revise", args)
	if err != nil {
		t.Fatal(err)
	}
	if v := res.JSON.(pageapi.EmberTaskSummary); v.ID != task.ID || v.State != "doing" || v.ThreadID != task.ThreadID || v.Outcome != "" || !v.EndedAt.IsZero() {
		t.Fatalf("reopened: %+v", v)
	}
	f.invoke(t, "ember.task.update", map[string]string{"id": task.ID, "state": "done", "outcome": "Two"})
	if _, err := f.reg.Invoke(t.Context(), resident, "ember.task.revise", args); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatalf("accepted stale receipt: %v", err)
	}
	versions := strings.Split(f.invoke(t, "ember.task.versions", id).Message, "\n")
	if len(versions) != 2 || !strings.HasPrefix(versions[0], "v2 "+task.ID+"@") || !strings.Contains(versions[0], " Release · Two · ") || !strings.Contains(versions[1], " Release · One · ") {
		t.Fatalf("versions: %q", versions)
	}
}
