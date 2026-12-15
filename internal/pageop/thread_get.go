package pageop

import (
	"context"
	"errors"
	"strings"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/types/known/timestamppb"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadGet, threadGet{d}) })
}

// threadGet is one thread. Like a command, it also takes the end of an id.
type threadGet struct{ Deps }

func (threadGet) Normalize(a *pageapi.OnThread) error {
	if a.ID = pageapi.Thread(strings.TrimSpace(string(a.ID))); a.ID == "" {
		return errors.New("name a thread with id")
	}
	return nil
}

func (p threadGet) Read(ctx context.Context, a pageapi.OnThread) (pageapi.ThreadSummary, error) {
	id, err := command.ResolveThread(ctx, p.Thread, "id", string(a.ID))
	if err != nil {
		code := failure(err)
		if errors.Is(err, command.ErrInvalidArgs) {
			code = pageapi.Invalid // the end of several
		}
		return pageapi.ThreadSummary{}, &pageapi.Error{Code: code, Err: err}
	}
	res, err := answer(p.Thread.Get(ctx, connect.NewRequest(&v1.GetThreadRequest{Id: id})))
	if err != nil {
		return pageapi.ThreadSummary{}, err
	}
	return ThreadSummary(res.GetThread()), nil
}

// ThreadSummary is what a page gets of a thread, from a read and from an event. The thread
// has much more, such as what it was asked and what it reported: a field comes here by being
// declared, never by being there.
func ThreadSummary(t *v1.Thread) pageapi.ThreadSummary {
	out := pageapi.ThreadSummary{
		ID: t.GetId(), ProjectID: t.GetProjectId(), ProjectIDs: t.GetProjectIds(), WorktreePath: t.GetWorktreePath(),
		Name: t.GetName(), Model: t.GetModel(), Effort: t.GetEffort(),
		CreatedAt: timeOf(t.GetCreatedAt()), LastActivityAt: timeOf(t.GetLastActivityAt()),
		StatusReason: t.GetStatusReason(), Branch: t.GetBranch(), WorkspaceID: t.GetWorkspaceId(), Pinned: t.GetPinned(),
		StatusChangedAt: timeOf(t.GetStatusChangedAt()), ArchivedAt: timeOf(t.GetArchivedAt()),
		SnoozedUntil: timeOf(t.GetSnoozedUntil()), CreatedBy: t.GetCreatedBy(), Labels: t.GetLabels(), SavedAt: timeOf(t.GetSavedAt()),
		CostUSD: t.GetCostUsd(), ContextTokens: int(t.GetContextTokens()), ContextWindow: int(t.GetContextWindow()),
	}
	if t.GetState() != v1.ThreadState_THREAD_STATE_UNSPECIFIED {
		out.State = pageapi.ThreadState(t.GetState().String())
	}
	if t.GetStatus() != v1.ThreadStatus_THREAD_STATUS_UNSPECIFIED {
		out.Status = pageapi.ThreadStatus(t.GetStatus().String())
	}
	for _, c := range t.GetCheckoutPaths() {
		if c.GetPath() != "" { // else the thread has not recorded it yet
			out.Checkouts = append(out.Checkouts, pageapi.ThreadCheckout{ProjectID: c.GetProjectId(), Path: c.GetPath()})
		}
	}
	for _, l := range t.GetLinkedPullRequests() {
		out.LinkedPullRequests = append(out.LinkedPullRequests, pageapi.LinkedPullRequest{
			PullRequestTarget: pageapi.PullRequestTarget{Repo: l.GetSlug(), Number: l.GetNumber()}, URL: l.GetUrl(),
		})
	}
	return out
}

// timeOf is a message's time, zero for none.
func timeOf(t *timestamppb.Timestamp) time.Time {
	if t == nil {
		return time.Time{}
	}
	return t.AsTime()
}
