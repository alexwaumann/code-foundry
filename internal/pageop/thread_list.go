package pageop

import (
	"context"
	"errors"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadList, threadList{d}) })
}

// threadList is the threads of the sidebar, as the command thread.list finds them: without
// the app's own agents and the threads a plugin keeps for itself.
type threadList struct{ Deps }

func (threadList) Normalize(a *pageapi.ThreadFilter) error {
	if a.Limit == nil {
		limit := int32(50)
		a.Limit = &limit
	}
	if *a.Limit < 1 {
		return errors.New("limit must be a positive integer")
	}
	a.Project, a.Workspace = strings.TrimSpace(a.Project), strings.TrimSpace(a.Workspace)
	return nil
}

func (p threadList) Read(ctx context.Context, a pageapi.ThreadFilter) (pageapi.ThreadListResult, error) {
	res, err := answer(p.Thread.List(ctx, connect.NewRequest(&v1.ListThreadsRequest{Filter: &v1.ThreadFilter{
		IncludeArchived: a.Archived, Status: command.ThreadListStatus(string(a.Status)), State: command.ThreadListState(string(a.State)),
		Project: a.Project, Workspace: a.Workspace, Labels: labels(a.Label), Limit: *a.Limit,
	}})))
	if err != nil {
		return pageapi.ThreadListResult{}, err
	}
	return ThreadListResult(res.GetThreads()), nil
}

// ThreadListResult is what a page gets of several threads.
func ThreadListResult(list []*v1.Thread) (out pageapi.ThreadListResult) {
	for _, t := range list {
		out.Threads = append(out.Threads, ThreadSummary(t))
	}
	return out
}

func labels(list string) []string {
	var out []string
	for l := range strings.SplitSeq(list, ",") {
		if l = strings.TrimSpace(l); l != "" {
			out = append(out, l)
		}
	}
	return out
}
