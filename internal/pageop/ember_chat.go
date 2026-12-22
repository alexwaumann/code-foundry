package pageop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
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

// emberRequestList is the requests of the board that match.
type emberRequestList struct{ emberPrivate }

func (emberRequestList) Normalize(a *pageapi.EmberRequestListArgs) error {
	return emberSearch(&a.Query, a.From, a.To, &a.Limit)
}

func (p emberRequestList) Read(ctx context.Context, a pageapi.EmberRequestListArgs) (pageapi.EmberRequestListResult, error) {
	// Only a query looks in the chat: the board has the rest.
	h := ember.RequestHistory{Board: p.Ember.Snapshot()}
	if a.Query != "" {
		var err error
		if h, err = p.Ember.RequestHistory(ctx); err != nil {
			return pageapi.EmberRequestListResult{}, emberError(err)
		}
	}
	found, more := ember.Search{Query: a.Query, From: a.From, To: a.To, Limit: a.Limit}.Requests(h)
	out := pageapi.EmberRequestListResult{Items: make([]pageapi.EmberRequest, len(found)), More: more}
	for i, r := range found {
		out.Items[i] = publicrecord.EmberRequest(r)
	}
	n, err := pageSize(out.Items, a.Limit)
	if err != nil {
		return pageapi.EmberRequestListResult{}, err
	}
	out.More = out.More || n < len(out.Items)
	out.Items = out.Items[:n:n]
	return out, nil
}

// Changes are those of the board, which has the requests. With a query they are only those of
// what it looks at, and a message of the user's: the chat is not gone through again each time a
// worker takes a step.
func (p emberRequestList) Changes(a pageapi.EmberRequestListArgs) []plugin.Change {
	if a.Query == "" {
		return p.emberChanges()
	}
	return []plugin.Change{p.emberChangesOf(requestText), p.userMessages()}
}

// requestText is what a query of the requests looks at on the board.
func requestText(s *ember.Snapshot) string {
	of := []any{s.ResetID, s.Requests}
	for _, t := range s.Tasks {
		of = append(of, t.ID, t.ParentID, t.Title, t.Detail, t.Branch, t.Outcome, t.ThreadID)
		if t.Thread != nil {
			of = append(of, t.Thread.Name, t.Thread.Report.Summary)
		}
	}
	text, _ := json.Marshal(of) // strings and requests
	return string(text)
}

// emberFollowUpList is the follow-ups that match and what is proposed about them.
type emberFollowUpList struct{ emberPrivate }

func (emberFollowUpList) Normalize(a *pageapi.EmberFollowUpListArgs) error {
	if field, err := followUpQuery(*a).Check(); err != nil {
		return fmt.Errorf("%s: %w", field, err)
	}
	return nil
}

func followUpQuery(a pageapi.EmberFollowUpListArgs) ember.FollowUpQuery {
	return ember.FollowUpQuery{
		ID: a.ID, Request: a.Request, State: string(a.State), Project: a.Project, Title: a.Title, Exclude: a.Exclude,
		Zone: a.Zone, Day: a.Day, From: a.From, To: a.To, MoveTo: a.MoveTo,
	}
}

func (p emberFollowUpList) Read(_ context.Context, a pageapi.EmberFollowUpListArgs) (pageapi.EmberFollowUpListResult, error) {
	snap := p.Ember.Snapshot()
	sel, field, err := followUpQuery(a).Select(snap, p.Ember.Now())
	if err != nil {
		return pageapi.EmberFollowUpListResult{}, pageapi.Errorf(pageapi.Invalid, "%s: %v", field, err)
	}
	return publicrecord.EmberFollowUps(snap, sel), nil
}

// Changes are those of the board, and for a read of today or tomorrow or of a move the clock's
// too: the next day of its zone begins, or a move's new time comes, past which it is refused.
func (p emberFollowUpList) Changes(a pageapi.EmberFollowUpListArgs) []plugin.Change {
	q := followUpQuery(a)
	if q.Day != "today" && q.Day != "tomorrow" && q.MoveTo == "" {
		return p.emberChanges()
	}
	// The board decides when a move's time is, so each of its changes sets the clock again.
	again := make(chan struct{}, 1)
	return []plugin.Change{
		calm(plugin.On(p.Bus, func(ember.Changed) bool {
			select {
			case again <- struct{}{}:
			default:
			}
			return true
		})),
		plugin.From(func(ctx context.Context, changed func()) error {
			var timer *time.Timer
			var rang <-chan time.Time // nil while nothing is to come
			set := func() {
				if timer != nil {
					timer.Stop()
				}
				timer, rang = nil, nil
				now := p.Ember.Now()
				if at, ok := q.NextChange(p.Ember.Snapshot(), now); ok {
					timer = time.NewTimer(at.Sub(now))
					rang = timer.C
				}
			}
			set() // before the first read
			go func() {
				defer func() {
					if timer != nil {
						timer.Stop()
					}
				}()
				for {
					select {
					case <-ctx.Done():
						return
					case <-again:
						plugin.Guard(ctx, set)
					case <-rang:
						changed()
						plugin.Guard(ctx, set)
					}
				}
			}()
			return nil
		}),
	}
}

// orEmpty is a list that is never null.
func orEmpty[T any](list []T) []T {
	if list == nil {
		return []T{}
	}
	return list
}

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
	return checkDays(from, to)
}

// checkDays checks the first and the last day of a search.
func checkDays(from, to string) error {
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
		out.Items[i] = publicrecord.EmberMessage(m)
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
		p.userMessages(),
	}
}

// userMessages is a message of the user's in Ember's chat.
func (p emberPrivate) userMessages() plugin.Change {
	return calm(plugin.On(p.Bus, func(e thread.ThreadEvent) bool {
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
	}))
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
			CreatedAt: utc(e.At), Kind: closed[pageapi.EmberRecordKind](e.Kind), Text: e.Text, ItemID: e.ItemID, RequestID: e.RequestID, RequestTitle: e.RequestTitle,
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
