package plugin_test

import (
	"context"
	"slices"
	"sync/atomic"
	"testing"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/pageop"
	"github.com/alexwaumann/code-foundry/internal/pageop/pageoptest"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// countedDetails is pageop.PullRequests that counts the reads of a pull request's detail.
type countedDetails struct {
	pageop.PullRequests
	reads atomic.Int32
}

func (c *countedDetails) PullRequestSummary(context.Context, string, int) (*v1.PullRequest, error) {
	return &v1.PullRequest{}, nil
}

func (c *countedDetails) PullRequestDetail(context.Context, string, int) (*v1.PullRequestDetail, *v1.PullRequest, error) {
	c.reads.Add(1)
	return &v1.PullRequestDetail{}, &v1.PullRequest{}, nil
}

// The window reads ahead for the pull request tab that a tag or a row opens
// (gui/frontend/src/stores/prPrefetch.ts), and the page that a plugin draws in that tab asks for
// pr.get with the tab's thread, which the work in it answers for. The two are one read when the
// window names the tab's thread, with the pull request as the tag has it in any letter case, and
// whatever the page selects of the whole. Another thread's or none is read again.
func TestWindowPrefetchMeetsThePage(t *testing.T) {
	for name, tc := range map[string]struct {
		thread string
		reads  int32
	}{
		"the tab's thread": {"s-1", 1},
		"another thread":   {"s-2", 2},
		"no thread":        {"", 2},
	} {
		t.Run(name, func(t *testing.T) {
			deps := pageoptest.Deps()
			details := &countedDetails{PullRequests: deps.PullRequests}
			deps.PullRequests = details
			all, err := pageop.Providers(deps)
			if err != nil {
				t.Fatal(err)
			}
			e := newEnv(t, func(o *plugin.Options) {
				o.Facts = &fakeFacts{threads: map[string]plugin.ThreadFacts{"s-1": {ID: "s-1"}, "s-2": {ID: "s-2"}}}
				o.Providers = slices.DeleteFunc(all, func(p plugin.Provider) bool { return p.Operation().Name != "pr.get" })
			})
			_, detail, _, _ := e.frontendCalls() // the page of a tab of s-1
			if err := e.m.PrefetchData(t.Context(), plugin.DataCall{Resource: "pr.get", Args: `{"repo":"Owner/Repo","number":7}`, Thread: tc.thread}); err != nil {
				t.Fatal(err)
			}
			req := following(detail, "pr.get", `{"repo":"owner/repo","number":7}`)
			req.Select = []string{"pullRequest", "commit.mergeable", "body"}
			if _, err := e.m.CallFrontend(t.Context(), req); err != nil {
				t.Fatal(err)
			}
			if got := details.reads.Load(); got != tc.reads {
				t.Errorf("the detail was read %d times, want %d", got, tc.reads)
			}
		})
	}
}
