package pageop_test

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/action"
	"github.com/alexwaumann/code-foundry/internal/store/action/actiontest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/project"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// joined answers with what the thread store has from other stores, which its fake has not:
// how a subscription's target is doing, and a project's name.
type joined struct {
	codefoundryv1connect.ThreadServiceHandler
	runs *actiontest.Fake
	mu   sync.Mutex
	says map[string]string
}

func (j *joined) set(id, text string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.says[id] = text
}

func (j *joined) ListSubscriptions(ctx context.Context, q *connect.Request[v1.ListThreadSubscriptionsRequest]) (*connect.Response[v1.ListThreadSubscriptionsResponse], error) {
	res, err := j.ThreadServiceHandler.ListSubscriptions(ctx, q)
	if err != nil {
		return nil, err
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	for _, s := range res.Msg.GetSubscriptions() {
		if r, ok := j.runs.Snapshot().Run(s.GetTargetId()); ok && r.Finished() {
			s.TargetStatus = fmt.Sprintf("exited %d", r.ExitCode)
		}
		if text, ok := j.says[s.GetTargetId()]; ok {
			s.TargetStatus = text
		}
	}
	return res, nil
}

func (j *joined) Checkouts(ctx context.Context, q *connect.Request[v1.ThreadCheckoutsRequest]) (*connect.Response[v1.ThreadCheckoutsResponse], error) {
	res, err := j.ThreadServiceHandler.Checkouts(ctx, q)
	if err != nil {
		return nil, err
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	for _, c := range res.Msg.GetCheckouts() {
		if name, ok := j.says[c.GetProjectId()]; ok {
			c.ProjectName = name
		}
	}
	return res, nil
}

// A page hears of what other stores say of a thread's subscriptions and checkouts, long before
// anything would be looked at again.
func TestWhatOtherStoresSayOfAThread(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := threadDeps()
		runs := actiontest.New(d.Bus)
		d.Actions = runs
		j := &joined{ThreadServiceHandler: d.Thread, runs: runs, says: map[string]string{}}
		d.Thread = j
		const lead, worker, stranger = "s-0000000000a1", "s-0000000000b2", "s-0000000000c3"
		one := func(id, name string, change ...func(*thread.Thread)) {
			th := thread.Thread{ID: id, Name: name, State: thread.StateConnected, Status: thread.StatusIdle, ProjectID: "p-1"}
			for _, f := range change {
				f(&th)
			}
			d.store.Put(th)
		}
		one(lead, "Lead")
		one(worker, "Worker")
		one(stranger, "Stranger")
		a, err := runs.Create(t.Context(), action.CreateOptions{ProjectID: "p-1", Name: "test", Command: "make"})
		if err != nil {
			t.Fatal(err)
		}
		run, err := runs.Run(t.Context(), action.RunOptions{Action: a.ID, Worktree: "/w"})
		if err != nil {
			t.Fatal(err)
		}
		for i, target := range []thread.Subscription{
			{TargetKind: thread.TargetThread, TargetID: worker}, {TargetKind: thread.TargetActionRun, TargetID: run.ID},
			{TargetKind: thread.TargetPullRequest, TargetID: "o/r#7"}, {TargetKind: thread.TargetPlugin, TargetID: "ci/build.done"},
		} {
			target.ID, target.SubscriberID, target.Condition = fmt.Sprintf("sub-%d", i), lead, thread.CondFinished
			d.store.PutSubscription(target)
		}
		c := d.count()
		f := follow(t, d.Deps, map[string]string{"thread.subscriptions": `{"id":"` + lead + `"}`, "thread.checkouts": `{"id":"` + lead + `"}`})
		subscriptions := func(texts ...string) map[string][]string { return map[string][]string{"thread.subscriptions": texts} }
		f.want("at first", map[string][]string{"thread.subscriptions": {`"targetName":"Worker","targetStatus":"idle"`}, "thread.checkouts": {`"p-1"`}})

		one(worker, "Builder")
		f.want("a target was renamed", subscriptions(`"targetName":"Builder"`))
		one(worker, "Builder", func(t *thread.Thread) { t.Status = thread.StatusBusy })
		f.want("a target works", subscriptions(`"targetStatus":"busy"`))
		if err := runs.Finish(run.ID, 2, ""); err != nil {
			t.Fatal(err)
		}
		f.want("a run ended", subscriptions(`"targetStatus":"exited 2"`))
		j.set("o/r#7", "merged")
		bus.Publish(d.Bus, gh.BranchPullRequestsUpdated{Slug: "O/R", HeadRef: "b"})
		f.want("a branch's pull request", subscriptions(`"targetStatus":"merged"`))
		j.set("o/r#7", "open")
		bus.Publish(d.Bus, gh.DashboardUpdated{})
		f.want("a pull request of the dashboard", subscriptions(`"targetStatus":"open"`))
		j.set("ci/build.done", "stopped")
		bus.Publish[plugin.Event](d.Bus, plugin.Changed{Plugin: plugin.Plugin{Name: "ci"}})
		f.want("a plugin", subscriptions(`"targetStatus":"stopped"`))

		j.set("p-1", "renamed")
		bus.Publish[project.Event](d.Bus, project.ProjectUpdated{Project: project.Project{ID: "p-1", Name: "renamed"}})
		f.want("a project was renamed", map[string][]string{"thread.checkouts": {`"projectName":"renamed"`}})

		// What concerns none of them is not read for, nor what a thread that works says of itself.
		c.take()
		j.set("o/r#7", "a read would show this")
		one(stranger, "Renamed")
		bus.Publish(d.Bus, gh.BranchPullRequestsUpdated{Slug: "o/rest", HeadRef: "b"})
		bus.Publish[plugin.Event](d.Bus, plugin.Changed{Plugin: plugin.Plugin{Name: "other"}})
		bus.Publish[project.Event](d.Bus, project.ProjectUpdated{Project: project.Project{ID: "p-2"}})
		if _, err := runs.Run(t.Context(), action.RunOptions{Action: a.ID, Worktree: "/w"}); err != nil {
			t.Fatal(err)
		}
		for i := range 100 {
			one(worker, "Builder", func(t *thread.Thread) {
				t.Status, t.BusyTool, t.ContextTokens = thread.StatusBusy, fmt.Sprint("step ", i), int64(i)
			})
			time.Sleep(100 * time.Millisecond)
		}
		f.want("what concerns nobody", nil)
		if n := c.take(); n != 0 {
			t.Errorf("%d reads for what concerns none of them", n)
		}
		if err := d.store.Remove(t.Context(), worker); err != nil {
			t.Fatal(err)
		}
		f.want("a target was removed", subscriptions(`"targetStatus":"gone"`))
	})
}

// What a thread's Claude reported is gone with the thread, and cannot be asked for while its
// transcript is missing. Neither is in the thread's log.
func TestThreadThatCannotAnswer(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := threadDeps()
		const id = "s-0000000000a1"
		put := func(missing bool, tool string) {
			d.store.Put(thread.Thread{ID: id, State: thread.StateDisconnected, TranscriptMissing: missing, BusyTool: tool})
		}
		put(true, "")
		d.store.PutSlashCommands(id, []thread.SlashCommand{{Name: "deploy"}})
		d.store.PutMcp(id, &thread.McpStatus{Servers: []thread.McpServer{{Name: "docs"}}})
		c := d.count()
		f := follow(t, d.Deps, map[string]string{"thread.mcp": `{"id":"` + id + `"}`, "thread.commands": `{"id":"` + id + `"}`})
		both := func(mcp, commands string) map[string][]string {
			return map[string][]string{"thread.mcp": {mcp}, "thread.commands": {commands}}
		}
		f.want("its transcript is missing", both("failed: failed_precondition", "failed: failed_precondition"))
		put(false, "")
		f.want("it is there again", both(`"name":"docs"`, `"name":"deploy"`))
		c.take()
		for i := range 100 {
			put(false, fmt.Sprint("step ", i))
			time.Sleep(100 * time.Millisecond)
		}
		f.want("it works", nil)
		if n := c.take(); n != 0 {
			t.Errorf("%d reads while it works", n)
		}
		if err := d.store.Remove(t.Context(), id); err != nil {
			t.Fatal(err)
		}
		f.want("it was removed", both("not-found: ", "not-found: "))
	})
}
