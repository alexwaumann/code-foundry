package pageop

import (
	"context"
	"errors"
	"strings"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

func init() {
	provide(func(d Deps) plugin.Provider { return plugin.OneShot(pageapi.ThreadRequestRead, threadRequest{d}) })
}

// threadRequest is a request whole, with the lines of the terminal it asks to read: the
// window's Needs you card, which has no Watch of the thread. Its command is the window's alone
// (windowReads), so the lines reach nobody else.
type threadRequest struct{ Deps }

func (threadRequest) Normalize(a *pageapi.ThreadRequestArgs) error {
	if err := needThread(&a.Thread); err != nil {
		return err
	}
	if a.Item = strings.TrimSpace(a.Item); a.Item == "" {
		return errors.New("name the request's item with item")
	}
	return nil
}

func (p threadRequest) Read(ctx context.Context, a pageapi.ThreadRequestArgs) (out pageapi.ThreadRequestDetail, err error) {
	it, err := p.Threads.Item(ctx, string(a.Thread), a.Item)
	if errors.Is(err, thread.ErrItemGone) {
		return out, &pageapi.Error{Code: pageapi.NotFound, Err: err}
	}
	if err != nil {
		return out, storeError(err)
	}
	m := p.Threads.messages.Item(it)
	r := publicrecord.RequestOf(m)
	if r == nil {
		return out, pageapi.Errorf(pageapi.NotFound, "the item %s is no request", a.Item)
	}
	out.Item = publicrecord.Item(m, true)
	if t := r.GetApp().GetTerminal(); t != nil {
		out.Terminal = &pageapi.RequestTerminal{Name: t.GetName(), Folder: t.GetFolder(), Command: t.GetCommand(), Tail: append([]string{}, t.GetTail()...)}
	}
	return out, nil
}

var _ plugin.CallerGuard[pageapi.ThreadRequestArgs, pageapi.ThreadRequestDetail] = threadRequest{}

// Keep refuses a request of Ember's chat as thread.read does, should anybody but the window
// get to the read.
func (p threadRequest) Keep(by command.Asker, a pageapi.ThreadRequestArgs) (func(pageapi.ThreadRequestDetail) pageapi.ThreadRequestDetail, error) {
	return nil, p.keepChat(by, string(a.Thread))
}
