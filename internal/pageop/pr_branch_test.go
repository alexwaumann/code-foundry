package pageop_test

import (
	"context"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1/codefoundryv1connect"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/db/dbtest"
	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// branchGitHub counts the reads of a branch.
type branchGitHub struct {
	codefoundryv1connect.UnimplementedGhServiceHandler
	reads atomic.Int32
}

func (g *branchGitHub) GetBranchPullRequests(context.Context, *connect.Request[v1.GetBranchPullRequestsRequest]) (*connect.Response[v1.GetBranchPullRequestsResponse], error) {
	g.reads.Add(1)
	return connect.NewResponse(&v1.GetBranchPullRequestsResponse{}), nil
}

// A page that follows a branch reads it at a poll of that branch and for another viewer. It
// also reads it twice in the time after which the GitHub store stops polling a branch that
// nobody reads, or the branch would go stale on the page.
func TestPRBranchIsReadAgain(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		github := &branchGitHub{}
		d.Gh = github
		m, err := plugin.New(plugin.Options{
			Dir: t.TempDir(), DataDir: t.TempDir(), LogDir: t.TempDir(), DB: dbtest.Open(t), Commands: command.NewRegistry(), Bus: d.Bus,
			Providers: providers(t, d),
		})
		if err != nil {
			t.Fatal(err)
		}
		defer m.Close()
		if _, err := m.WatchArtifactResource(t.Context(), "doc", "pr.branch", `{"repo":"O/R","branch":" topic "}`); err != nil {
			t.Fatal(err)
		}
		want := func(when string, n int32) {
			t.Helper()
			synctest.Wait()
			if got := github.reads.Load(); got != n {
				t.Fatalf("%s: %d reads, want %d", when, got, n)
			}
		}
		want("at first", 1)
		bus.Publish(d.Bus, gh.BranchPullRequestsUpdated{Slug: "o/r", HeadRef: "other"})
		bus.Publish(d.Bus, gh.BranchPullRequestsUpdated{Slug: "o/other", HeadRef: "topic"})
		want("after another branch's poll", 1)
		bus.Publish(d.Bus, gh.BranchPullRequestsUpdated{Slug: "o/r", HeadRef: "topic"})
		want("after its poll", 2)
		bus.Publish(d.Bus, gh.ViewerUpdated{})
		want("for another viewer", 3)
		time.Sleep(gh.DefaultHotLease - time.Second)
		want("before the store's lease ends", 4)
		time.Sleep(10 * gh.DefaultHotLease)
		want("ten leases later", 24)
	})
}
