package pageop_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/operation"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

// stepRunner prints "done" and ends each command when the test says so.
type stepRunner chan struct{}

func (r stepRunner) Run(context.Context, operation.Cmd) operation.Result {
	<-r
	return operation.Result{Combined: "done\n"}
}

// A page follows an operation from the queue to its failure, what it prints on the way, and
// the last one of each checkout, whatever the app opened in an editor since.
func TestGitOperationsAreFollowed(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		git := projecttest.NewGitStatuses(d.Bus)
		d.Git = git
		git.Set("p", project.GitStatus{})
		step := make(stepRunner)
		exec := operation.NewExecutor(operation.ExecutorOptions{Journal: d.Operations, Runner: step, Workers: 4, Timeouts: map[operation.Kind]time.Duration{
			operation.KindPush: time.Hour, operation.KindFetch: time.Hour, operation.KindReveal: time.Hour,
		}})
		defer exec.Close()
		start := func(kind operation.Kind, projectID, dir string, fail error) {
			go func() {
				_, _ = exec.Submit(context.Background(), operation.Request{
					Op: operation.Op{Kind: kind, Title: kind.String(), ProjectID: projectID, WorktreePath: dir, Branch: "b"}, Lane: dir,
					Body: func(ctx context.Context, r *operation.Run) (string, string, error) {
						_, err := r.Exec(ctx, operation.Cmd{Name: "git", Args: []string{kind.String()}})
						return "fine", "", errors.Join(err, fail)
					},
				})
			}()
			synctest.Wait()
		}
		f := follow(t, d, map[string]string{
			"git.operations": `{"projectId":"p"}`, "git.operation.get": `{"id":"op-2"}`, "git.operation.output": `{"id":"op-2"}`,
		})
		f.want("at first", map[string][]string{"git.operations": {`{"operations":[]}`}, "git.operation.get": {"not-found: "}, "git.operation.output": {"not-found: "}})
		start(operation.KindFetch, "p", "/a", nil)
		start(operation.KindPush, "p", "/a", errors.New("no remote named origin"))
		f.want("one runs and one waits", map[string][]string{
			"git.operations":    {`"id":"op-1","kind":"fetch","state":"running"`, `"id":"op-2","kind":"push","state":"queued"`},
			"git.operation.get": {`"state":"queued"`, `"branch":"b"`}, "git.operation.output": {`{"text":""}`},
		})
		step <- struct{}{}
		got := f.want("the first ended", map[string][]string{
			"git.operations": {`"state":"running"`, `"state":"succeeded"`}, "git.operation.get": {`"state":"running"`}, "git.operation.output": {`{"text":"$ git push\n"}`},
		})
		if list := got["git.operations"]; strings.Index(list, "op-2") > strings.Index(list, "op-1") {
			t.Errorf("the running one is not first: %s", list)
		}
		step <- struct{}{}
		got = f.want("the second failed", map[string][]string{
			"git.operations":       {`"id":"op-2"`, `"state":"failed"`, `"summary":"no remote named origin"`},
			"git.operation.get":    {`"state":"failed"`, `"finishedAt":"`},
			"git.operation.output": {`{"text":"$ git push\ndone\n"}`},
		})
		if strings.Contains(got["git.operations"], "op-1") {
			t.Errorf("two that ended in one checkout: %s", got["git.operations"])
		}
		start(operation.KindFetch, "q", "/b", nil)
		step <- struct{}{}
		for range operation.KeepFinished + 1 {
			start(operation.KindReveal, "p", "/a", nil)
			step <- struct{}{}
		}
		f.want("another project's, and things that are opened", nil)
		for args, want := range map[string]string{`{}`: "op-3", `{"worktree":"/a"}`: "op-2", `{"projectId":"nope"}`: "not-found: "} {
			if got := told(f.m.ReadArtifactResource(t.Context(), "git.operations", args)); !strings.Contains(got, want) {
				t.Errorf("%s: %s, want %s", args, got, want)
			}
		}
		if got := told(f.m.ReadArtifactResource(t.Context(), "git.operation.get", `{"id":"op-4"}`)); !strings.HasPrefix(got, "not-found: ") {
			t.Errorf("something that was opened: %s", got)
		}
		for i := range operation.KeepLast {
			start(operation.KindFetch, "q", fmt.Sprint("/many/", i), nil)
			step <- struct{}{}
		}
		f.want("others took its place", map[string][]string{
			"git.operations": {`{"operations":[]}`}, "git.operation.get": {"not-found: "}, "git.operation.output": {"not-found: "},
		})
	})
}
