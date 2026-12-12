package command

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/ember"
)

// Keep old chats out of the resident's tools, including any CLI invocation
// carrying a view override. Only Settings can commit a reviewed reset.
func registerEmberReset(r *Registry, store EmberBackend) error {
	window := func(settings bool, run func(context.Context, Args) (any, error)) func(context.Context, Context, Args) (Result, error) {
		return func(ctx context.Context, c Context, a Args) (Result, error) {
			if !c.FromWindow() || settings && c.ActiveView != "settings" {
				return Result{}, connect.NewError(connect.CodePermissionDenied, errors.New("open Ember in Code Foundry to do this"))
			}
			out, err := run(ctx, a)
			if err != nil {
				return Result{}, emberErr("", err)
			}
			return Result{JSON: out}, nil
		}
	}
	return r.RegisterAll(
		Command{
			Name: "ember.reset.review", Title: "Ember: Review Reset", Category: emberCategory,
			Description: "Review the private data to clear and any work still running in Settings.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, ReadOnly: true,
			Run: window(true, func(ctx context.Context, _ Args) (any, error) { return store.ReviewReset(ctx) }),
		},
		Command{
			Name: "ember.reset.apply", Title: "Ember: Reset Ember", Category: emberCategory,
			Description: "Clear the reviewed private state and start a fresh Ember chat from Settings.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, Page: PageState,
			Args: []ArgSpec{
				{Name: "token", Type: String, Required: true, Description: "Current Settings review"},
				{Name: "confirmation", Type: String, Required: true, Description: "Confirmation typed in Settings"},
			},
			Run: window(true, func(ctx context.Context, a Args) (any, error) {
				if !ConfirmedIn(ctx) {
					return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("confirm the reset in Settings"))
				}
				return store.Reset(ctx, a.String("token"), a.String("confirmation"))
			}),
		},
		Command{
			Name: "ember.archive.list", Title: "Ember: List Previous Chats", Category: emberCategory,
			Description: "List read-only chats saved before previous resets.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, ReadOnly: true,
			Run: window(false, func(context.Context, Args) (any, error) { return store.ListArchives() }),
		},
		Command{
			Name: "ember.archive.read", Title: "Ember: Read Previous Chat", Category: emberCategory,
			Description: "Read one page of a previous chat in Ember.",
			NoPalette:   true, NoKeybinding: true, NoIndex: true, ReadOnly: true,
			Args: []ArgSpec{
				{Name: "id", Type: String, Required: true, Description: "Previous chat id"},
				{Name: "offset", Type: Int, Description: "Number of messages to skip"},
			},
			Run: window(false, func(_ context.Context, a Args) (any, error) {
				return store.ReadArchive(a.String("id"), a.Int("offset"))
			}),
		})
}

func (noEmber) ReviewReset(context.Context) (ember.ResetReview, error) {
	return ember.ResetReview{}, errNoEmber
}

func (noEmber) Reset(context.Context, string, string) (ember.ResetResult, error) {
	return ember.ResetResult{}, errNoEmber
}

func (noEmber) ListArchives() ([]ember.Archive, error) { return nil, errNoEmber }

func (noEmber) ReadArchive(string, int) (ember.ArchivePage, error) {
	return ember.ArchivePage{}, errNoEmber
}
