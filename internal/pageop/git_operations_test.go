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
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/project/projecttest"
)

// stepRunner prints "done" and ends each command when the test says so.
type stepRunner chan struct{}

func (r stepRunner) Run(context.Context, operation.Cmd) operation.Result {
	<-r
	return operation.Result{Combined: "done\n"}
}

// A page follows an operation in worktree.list from the queue to its failure, what it prints on
// the way, and the last one of each checkout, whatever the app opened in an editor since. Who
// selects no output is not woken as it prints, and who selects no operation is not woken by them.
func TestGitOperationsAreFollowed(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		git := projecttest.NewGitStatuses(d.Bus)
		d.Git = git
		d.Checkout = func(path string) (string, string, string) {
			if path == "/a" {
				return "p", "/a", ""
			}
			return "", "", ""
		}
		git.Set("p", project.GitStatus{State: project.GitCurrent, Checkouts: []project.Checkout{
			{Path: "/a", Main: true, Branch: "main", State: project.GitCurrent}, {Path: "/c", Branch: "c", State: project.GitCurrent},
		}})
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
		first, second := d.Operations.ID(1), d.Operations.ID(2)
		f := followCalls(t, d, map[string]plugin.DataCall{
			"all":    {Resource: "worktree.list", Args: `{"project":"p"}`},
			"ops":    {Resource: "worktree.list", Args: `{"worktree":"/a"}`, Select: []string{"items.operations.id", "items.operations.state"}},
			"status": {Resource: "worktree.list", Args: `{"project":"p"}`, Select: []string{"items.path", "items.branch"}},
		})
		none := `"path":"/a","main":true,"managed":false,"branch":"main","state":"current"`
		f.want("at first", map[string][]string{"all": {none, `"operations":[]`}, "ops": {`{"items":[{"operations":[]}]}`}, "status": {`"branch":"main"`}})
		start(operation.KindFetch, "p", "/a", nil)
		start(operation.KindPush, "p", "/a", errors.New("no remote named origin"))
		f.want("one runs and one waits", map[string][]string{
			"all": {`"id":"` + first + `","kind":"fetch","state":"running"`, `"id":"` + second + `","kind":"push","state":"queued"`, `"output":{"text":"","truncated":false}`},
			"ops": {`{"id":"` + first + `","state":"running"},{"id":"` + second + `","state":"queued"}`},
		})
		step <- struct{}{}
		got := f.want("the first ended", map[string][]string{
			"all": {`"state":"running"`, `"state":"done"`, `"output":{"text":"$ git push\n","truncated":false}`},
			"ops": {`{"id":"` + second + `","state":"running"},{"id":"` + first + `","state":"done"}`},
		})
		if list := got["all"]; strings.Index(list, second) > strings.Index(list, first) {
			t.Errorf("the running one is not first: %s", list)
		}
		step <- struct{}{}
		got = f.want("the second failed", map[string][]string{
			"all": {`"id":"` + second + `"`, `"state":"failed"`, `"summary":"no remote named origin"`, `"endedAt":"`, `"output":{"text":"$ git push\ndone\n","truncated":false}`},
			"ops": {`{"items":[{"operations":[{"id":"` + second + `","state":"failed"}]}]}`},
		})
		if strings.Contains(got["all"], first) {
			t.Errorf("two that ended in one checkout: %s", got["all"])
		}
		start(operation.KindFetch, "q", "/b", nil)
		step <- struct{}{}
		for range operation.KeepFinished + 1 {
			start(operation.KindReveal, "p", "/a", nil)
			step <- struct{}{}
		}
		f.want("another project's, and things that are opened", nil)
		for i := range operation.KeepLast {
			start(operation.KindFetch, "q", fmt.Sprint("/many/", i), nil)
			step <- struct{}{}
		}
		f.want("others took its place", map[string][]string{"all": {none, `"operations":[]`}, "ops": {`{"items":[{"operations":[]}]}`}})
	})
}
