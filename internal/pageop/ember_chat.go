package pageop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// What the user and Ember said and agreed on: the requests, the messages, the follow-ups and the
// search of all of it.

func init() {
	provide(func(d Deps) plugin.Provider {
		return plugin.Watched(pageapi.EmberRequestList, emberRequestList{emberPrivate{d}})
	})
	provide(func(d Deps) plugin.Provider {
		return plugin.Watched(pageapi.EmberFollowUpList, emberFollowUpList{emberPrivate{d}})
	})
	provide(func(d Deps) plugin.Provider {
		return plugin.Watched(pageapi.EmberRequestMessages, emberMessages{emberPrivate{d}})
	})
	provide(func(d Deps) plugin.Provider {
		return plugin.OneShot(pageapi.EmberRecall, emberRecall{emberPrivate{d}})
	})
}

// emberRequestList is the requests of the board.
type emberRequestList struct{ emberPrivate }

func (emberRequestList) Normalize(*pageapi.None) error { return nil }

func (p emberRequestList) Read(context.Context, pageapi.None) (pageapi.EmberRequestListResult, error) {
	list := p.Ember.Snapshot().Requests
	out := pageapi.EmberRequestListResult{Requests: make([]pageapi.EmberRequest, len(list))}
	for i, r := range list {
		out.Requests[i] = pageapi.EmberRequest{
			ID: r.ID, Title: r.Title, ItemID: r.ItemID, TaskIDs: orEmpty(r.TaskIDs), FollowupIDs: orEmpty(r.FollowupIDs), DecisionIDs: orEmpty(r.DecisionIDs),
			CreatedAt: utc(r.CreatedAt), UpdatedAt: utc(r.UpdatedAt),
		}
	}
	return out, nil
}

func (p emberRequestList) Changes(pageapi.None) []plugin.Change { return p.emberChanges() }

// orEmpty is a list that is never null.
func orEmpty[T any](list []T) []T {
	if list == nil {
		return []T{}
	}
	return list
}

// emberFollowUpList is the follow-ups and what is proposed about them.
type emberFollowUpList struct{ emberPrivate }

func (emberFollowUpList) Normalize(*pageapi.None) error { return nil }

func (p emberFollowUpList) Read(context.Context, pageapi.None) (pageapi.EmberFollowUpListResult, error) {
	snap := p.Ember.Snapshot()
	out := pageapi.EmberFollowUpListResult{FollowUps: make([]pageapi.EmberFollowUp, len(snap.FollowUps)), Proposals: make([]pageapi.EmberFollowUpProposal, len(snap.FollowUpProposals)), Error: snap.FollowUpError}
	for i, f := range snap.FollowUps {
		events := make([]pageapi.EmberFollowUpEvent, len(f.Events))
		for j, e := range f.Events {
			events[j] = pageapi.EmberFollowUpEvent{At: utc(e.At), Kind: closed[pageapi.EmberFollowUpEventKind](e.Kind), Text: e.Text, ItemID: e.ItemID}
		}
		out.FollowUps[i] = pageapi.EmberFollowUp{
			ID: f.ID, RequestID: f.RequestID, Title: f.Title, Project: f.Project, Instruction: f.Instruction, At: utc(f.At),
			State: closed[pageapi.EmberFollowUpState](f.State), Revision: f.Revision, Outcome: f.Outcome, Question: f.Question, Choices: f.Choices,
			CreatedAt: utc(f.CreatedAt), UpdatedAt: utc(f.UpdatedAt), Events: events,
		}
	}
	for i, q := range snap.FollowUpProposals {
		changes := make([]pageapi.EmberFollowUpChange, len(q.Changes))
		for j, c := range q.Changes {
			changes[j] = pageapi.EmberFollowUpChange{
				Action: pageapi.EmberFollowUpAction(c.Action), ID: c.ID, Revision: c.Revision, RequestID: c.RequestID,
				Title: c.Title, Project: c.Project, Instruction: c.Instruction, At: utc(c.At), PreviousAt: utc(c.PreviousAt),
			}
		}
		out.Proposals[i] = pageapi.EmberFollowUpProposal{ID: q.ID, ItemID: q.ItemID, CreatedAt: utc(q.CreatedAt), Changes: changes}
	}
	return out, nil
}

func (p emberFollowUpList) Changes(pageapi.None) []plugin.Change { return p.emberChanges() }

const (
	recordsUnasked = 20 // how many of Ember's records a search gives if it does not say
	recordsMost    = 200
)

// emberSearch checks a search of Ember's records and fills in its limit.
func emberSearch(query *string, from, to string, limit *int) error {
	*query = strings.TrimSpace(*query)
	if err := checkLimit(limit, recordsUnasked, recordsMost); err != nil {
		return err
	}
	if field, err := (ember.Search{From: from, To: to}).Check(); err != nil {
		return fmt.Errorf("%s: %w", field, err)
	}
	return nil
}

// emberMessages is what the user said to Ember.
type emberMessages struct{ emberPrivate }

func (emberMessages) Normalize(a *pageapi.EmberSearchArgs) error {
	return emberSearch(&a.Query, a.From, a.To, &a.Limit)
}

func (p emberMessages) Read(ctx context.Context, a pageapi.EmberSearchArgs) (pageapi.EmberMessagePage, error) {
	h, err := p.Ember.RequestHistory(ctx)
	if err != nil {
		return pageapi.EmberMessagePage{}, emberError(err)
	}
	chat, err := ember.MessagesAfter(h.Messages, a.After)
	if err != nil {
		return pageapi.EmberMessagePage{}, emberError(err)
	}
	found, more := ember.Search{Query: a.Query, From: a.From, To: a.To, Limit: a.Limit}.Messages(chat)
	out := pageapi.EmberMessagePage{Items: make([]pageapi.EmberMessage, len(found)), More: more}
	for i, m := range found {
		out.Items[i] = pageapi.EmberMessage{
			ItemID: m.ItemID, At: utc(m.At), Text: m.Text, Attachments: orEmpty(m.Attachments), RequestID: m.RequestID, TaskID: m.TaskID, Kind: closed[pageapi.EmberMessageKind](m.Kind),
		}
	}
	n, err := pageSize(out.Items, a.Limit)
	if err != nil {
		return pageapi.EmberMessagePage{}, err
	}
	out.More = out.More || n < len(out.Items)
	out.Items = out.Items[:n:n]
	if out.More {
		out.Next = out.Items[n-1].ItemID
	}
	return out, nil
}

// Changes are a message of the user's in Ember's chat, and whatever moves one to another request.
// A read goes through the whole chat, so the rest of what happens on the board is no reason.
func (p emberMessages) Changes(pageapi.EmberSearchArgs) []plugin.Change {
	return []plugin.Change{
		p.emberChangesOf(emberGroups),
		calm(plugin.On(p.Bus, func(e thread.ThreadEvent) bool {
			var it thread.Item
			switch e := e.(type) {
			case thread.ItemAppended:
				it = e.Item
			case thread.ItemUpdated:
				it = e.Item
			default:
				return false
			}
			return it.Kind == thread.KindUserMessage && e.Thread() == p.Ember.Snapshot().Status.ThreadID
		})),
	}
}

// emberGroups is which chat it is, and which messages and tasks belong to which request.
func emberGroups(s *ember.Snapshot) string {
	groups := []any{s.ResetID, s.Status.ThreadID}
	for _, t := range s.Tasks {
		groups = append(groups, t.ID, t.ParentID)
	}
	for _, r := range s.Requests {
		groups = append(groups, r.ID, r.TaskIDs, r.FollowupIDs, r.DecisionIDs)
	}
	text, _ := json.Marshal(groups) // strings only
	return string(text)
}

// emberRecall searches everything on record.
type emberRecall struct{ emberPrivate }

func (emberRecall) Normalize(a *pageapi.EmberRecallArgs) error {
	if a.Around != "" && (strings.TrimSpace(a.Query) != "" || a.From != "" || a.To != "" || a.Limit != 0 || a.After != "") {
		return errors.New("around is in place of a search: give nothing else with it")
	}
	return emberSearch(&a.Query, a.From, a.To, &a.Limit)
}

func (p emberRecall) Read(ctx context.Context, a pageapi.EmberRecallArgs) (pageapi.EmberRecallResult, error) {
	h, err := p.Ember.Recall(ctx, a.Around)
	if err != nil {
		return pageapi.EmberRecallResult{}, emberError(err)
	}
	entries, err := ember.EvidenceAfter(h.Entries, a.After)
	if err != nil {
		return pageapi.EmberRecallResult{}, emberError(err)
	}
	found, more := ember.Search{Query: a.Query, From: a.From, To: a.To, Limit: a.Limit}.Evidence(entries)
	out := pageapi.EmberRecallResult{Items: make([]pageapi.EmberRecord, len(found)), More: more, Warning: h.Warning}
	for i, e := range found {
		out.Items[i] = pageapi.EmberRecord{
			At: utc(e.At), Kind: closed[pageapi.EmberRecordKind](e.Kind), Text: e.Text, ItemID: e.ItemID, RequestID: e.RequestID, RequestTitle: e.RequestTitle,
			TaskID: e.TaskID, TaskTitle: e.TaskTitle, Detail: e.Detail, Branch: e.Branch, Version: int(e.Version),
		}
		if s, err := ember.ParseState(e.State); err == nil {
			out.Items[i].State = emberTaskState(s)
		}
	}
	n, err := pageSize(out.Items, a.Limit)
	if err != nil {
		return pageapi.EmberRecallResult{}, err
	}
	out.More = out.More || n < len(out.Items)
	out.Items = out.Items[:n:n]
	if out.More && a.Around == "" {
		out.Next = found[n-1].Next()
	}
	return out, nil
}

// fromMillis is a time that a store keeps in milliseconds.
func fromMillis(ms int64) time.Time { return time.UnixMilli(ms).UTC() }
