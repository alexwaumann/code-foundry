package command

import (
	"context"
	"errors"
	"reflect"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// EmberResetPrepared is ember.reset.prepare's JSON: what resetting Ember would clear, and the
// token of this review. No page reads it, since only the user resets Ember, in Settings.
type EmberResetPrepared struct {
	Enabled   bool                `json:"enabled"`
	ThreadID  string              `json:"threadId,omitempty"`
	Messages  int                 `json:"messages" doc:"These go to an archive. The rest is cleared."`
	Memories  int                 `json:"memories"`
	Requests  int                 `json:"requests"`
	Tasks     int                 `json:"tasks"`
	FollowUps int                 `json:"followUps" doc:"Those that are scheduled."`
	Questions int                 `json:"questions" doc:"Follow-ups that wait for an answer."`
	Timers    int                 `json:"timers"`
	Proposals int                 `json:"proposals"`
	Blockers  []EmberResetBlocker `json:"blockers" doc:"What works for Ember now. With any of these it cannot be reset."`
	Token     string              `json:"token" doc:"What ember.reset.apply takes: it resets only what this review counted."`
}

// EmberResetBlocker is something that has to end before a reset.
type EmberResetBlocker struct {
	Title    string `json:"title"`
	Detail   string `json:"detail"`
	ThreadID string `json:"threadId,omitempty"`
}

func emberResetPrepared(r ember.ResetReview) EmberResetPrepared {
	out := EmberResetPrepared{
		Enabled: r.Enabled, ThreadID: r.ThreadID, Messages: r.Messages, Memories: r.Memories, Requests: r.Requests, Tasks: r.Tasks,
		FollowUps: r.FollowUps, Questions: r.Questions, Timers: r.Timers, Proposals: r.Proposals, Token: r.Token,
		Blockers: make([]EmberResetBlocker, len(r.Blockers)),
	}
	for i, b := range r.Blockers {
		out.Blockers[i] = EmberResetBlocker(b)
	}
	return out
}

// EmberResetDone is ember.reset.apply's JSON.
type EmberResetDone struct {
	ThreadID string `json:"threadId" doc:"Ember's new thread, if it has one yet."`
	Enabled  bool   `json:"enabled"`
	ResetID  string `json:"resetId"`
	Archived bool   `json:"archived" doc:"The chat before went to an archive, which ember.archive.list has."`
}

// Keep old chats out of the resident's tools, including any CLI invocation
// carrying a view override. Only Settings can commit a reviewed reset. The old chats are the
// user's alone: the window shows them, and a terminal of theirs reads them.
func registerEmberReset(r *Registry, store EmberBackend) error {
	// settings: from the Settings page alone, where the review is on screen.
	window := func(settings bool, run func(context.Context, Context, Args) (Result, error)) func(context.Context, Context, Args) (Result, error) {
		return func(ctx context.Context, c Context, a Args) (Result, error) {
			if settings && c.ActiveView != "settings" {
				return Result{}, connect.NewError(connect.CodePermissionDenied, errors.New("open Ember in Settings to do this"))
			}
			out, err := run(ctx, c, a)
			if err != nil && connect.CodeOf(err) == connect.CodeUnknown {
				return Result{}, emberErr("", err)
			}
			return out, err
		}
	}
	return r.RegisterAll(
		Command{
			Internal: ForWindow,
			Name:     "ember.reset.prepare", Title: "Ember: Review Reset", Category: emberCategory, JSON: reflect.TypeFor[EmberResetPrepared](),
			Description: "Review the private data to clear and any work still running in Settings, with the token that ember.reset.apply takes.",
			NoPalette:   true, NoKeybinding: true, ReadOnly: true,
			Run: window(true, func(ctx context.Context, _ Context, _ Args) (Result, error) {
				review, err := store.ReviewReset(ctx)
				if err != nil {
					return Result{}, err
				}
				return Result{JSON: emberResetPrepared(review)}, nil
			}),
		},
		Command{
			Internal: ForWindow,
			Name:     "ember.reset.apply", Title: "Ember: Reset Ember", Category: emberCategory, JSON: reflect.TypeFor[EmberResetDone](),
			Description: "Clear the reviewed private state and start a fresh Ember chat from Settings.",
			NoPalette:   true, NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "token", Type: String, Required: true, Description: "Current Settings review"},
				{Name: "confirmation", Type: String, Required: true, Description: "Confirmation typed in Settings"},
			},
			Run: window(true, func(ctx context.Context, _ Context, a Args) (Result, error) {
				if !ConfirmedIn(ctx) {
					return Result{}, connect.NewError(connect.CodeFailedPrecondition, errors.New("confirm the reset in Settings"))
				}
				done, err := store.Reset(ctx, a.String("token"), a.String("confirmation"))
				if err != nil {
					return Result{}, err
				}
				return Result{JSON: EmberResetDone(done)}, nil
			}),
		},
		Command{
			Internal: ForUser,
			Name:     "ember.archive.list", Title: "Ember: List Previous Chats", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberArchiveListResult](),
			Description: "List read-only chats saved before previous resets.",
			NoPalette:   true, NoKeybinding: true, ReadOnly: true,
			Run: window(false, func(ctx context.Context, c Context, a Args) (Result, error) {
				return withRead[pageapi.EmberArchiveListResult](ctx, r, c, "ember.archive.list", a, Result{}, nil)
			}),
		},
		Command{
			Internal: ForUser,
			Name:     "ember.archive.read", Title: "Ember: Read Previous Chat", Category: emberCategory, JSON: reflect.TypeFor[pageapi.EmberArchivePage](),
			Description: "Read one page of a previous chat in Ember.",
			NoPalette:   true, NoKeybinding: true, ReadOnly: true,
			Args: []ArgSpec{
				{Name: "id", Type: String, Required: true, Description: "Previous chat id"},
				{Name: "after", Type: String, Description: "Go on after a page: its next"},
			},
			Run: window(false, func(ctx context.Context, c Context, a Args) (Result, error) {
				return withRead[pageapi.EmberArchivePage](ctx, r, c, "ember.archive.read", a, Result{}, nil)
			}),
		})
}

func (noEmber) ReviewReset(context.Context) (ember.ResetReview, error) {
	return ember.ResetReview{}, errNoEmber
}

func (noEmber) Reset(context.Context, string, string) (ember.ResetResult, error) {
	return ember.ResetResult{}, errNoEmber
}
