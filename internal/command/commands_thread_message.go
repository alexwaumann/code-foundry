package command

import (
	"context"
	"fmt"
	"reflect"
	"strconv"
	"strings"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.message.cancel and thread.message.resend: take back your own message Claude has
// not read (the queued bubble's and the not sent bubble's Cancel), and send a not sent
// one again (its Re-send). The daemon decides what can be taken back and refuses the rest
// with why (internal/store/thread cancel.go).

// ResendThreadMessageResult is what Thread.ResendMessage gives.
type ResendThreadMessageResult struct {
	// The new UserMessage item.
	Item *v1.ThreadItem
	// The names of the attachments that were no longer staged: sent without them.
	GoneAttachments []string
}

// MessageBackend is what thread.message.cancel and thread.message.resend need of
// internal/api's Thread.
type MessageBackend interface {
	CancelMessage(ctx context.Context, threadID, itemID string) (*v1.ThreadItem, error)
	ResendMessage(ctx context.Context, threadID, itemID string) (*ResendThreadMessageResult, error)
}

// messageArg names the message: its item id, or #N as thread read prints it.
var messageArg = ArgSpec{Name: "message", Type: String, Required: true, Positional: true,
	Description: "The message: #N as thread read prints it, or its item id"}

func threadMessageCancel(b ThreadBackend) Command {
	return Command{
		Name:      "thread.message.cancel",
		Page:      &PageAction{Changes: []string{"thread.read"}},
		JSON:      reflect.TypeFor[pageapi.TranscriptItem](),
		NoPalette: true, // a message's own control: its bubble's Cancel
		// The user's own messages only: an agent's are another thread's (SentBy), so no
		// agent needs it (like thread.unread).
		NoIndex: true,
		Title:   "Cancel Message",
		Description: "Take back a message you sent that Claude has not read: one still queued (sent while Claude worked) leaves " +
			"Claude's queue and Claude never sees it; a not sent one (Claude stopped first, or an interrupt held it) just goes. " +
			"It leaves the conversation; its text is printed (the app puts it back in the composer). Refused when Claude already read it, " +
			"or for a message another thread sent or a wake.",
		Category:     "Thread",
		NoKeybinding: true,
		Args:         []ArgSpec{messageArg, threadArg()},
		When:         hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			id := a.String("thread")
			item, err := messageItemID(ctx, b, id, a.String("message"))
			if err != nil {
				return Result{}, err
			}
			it, err := b.CancelMessage(ctx, id, item)
			if err != nil {
				return Result{}, err
			}
			return Result{Message: fmt.Sprintf("cancelled #%d of thread %s; it said:\n%s", it.GetOrdinal(), id, it.GetUserMessage().GetText()), JSON: publicrecord.Item(it, true)}, nil
		},
	}
}

// MessageResent is thread.message.resend's --json.
type MessageResent struct {
	Item            pageapi.TranscriptItem `json:"item" doc:"The new message."`
	GoneAttachments []string               `json:"goneAttachments" doc:"The attachments that were no longer staged, which it went without."`
}

func threadMessageResend(b ThreadBackend) Command {
	return Command{
		Name: "thread.message.resend",
		// Says to a thread again what the user said.
		AnswersForUser: true,
		Internal:       ForWindow,
		JSON:           reflect.TypeFor[MessageResent](),
		NoPalette:      true, // a message's own control: its bubble's Re-send
		NoIndex:        true,
		Title:          "Re-send Message",
		Description: "Send a not sent message again (Claude stopped before it read it, or an interrupt held it): the same text, tags and " +
			"attachments go as a new message, like thread send (a stopped thread starts, a working one queues it), and the old one goes. " +
			"An attachment no longer staged is left out, and said so.",
		Category:     "Thread",
		NoKeybinding: true,
		Args:         []ArgSpec{messageArg, threadArg()},
		When:         hasThread,
		Run: func(ctx context.Context, _ Context, a Args) (Result, error) {
			id := a.String("thread")
			item, err := messageItemID(ctx, b, id, a.String("message"))
			if err != nil {
				return Result{}, err
			}
			res, err := b.ResendMessage(ctx, id, item)
			if err != nil {
				return Result{}, err
			}
			msg := fmt.Sprintf("sent again to thread %s as #%d", id, res.Item.GetOrdinal())
			if gone := res.GoneAttachments; len(gone) > 0 {
				msg += "; without " + strings.Join(gone, ", ") + ": no longer staged"
			}
			return Result{Message: msg, JSON: MessageResent{Item: publicrecord.Item(res.Item, true), GoneAttachments: orEmpty(res.GoneAttachments)}}, nil
		},
	}
}

// messageItemID is ref's item id: ref itself, or the item whose ordinal #N (or N) names.
func messageItemID(ctx context.Context, b ThreadBackend, threadID, ref string) (string, error) {
	ref = strings.TrimSpace(ref)
	n, err := strconv.ParseInt(strings.TrimPrefix(ref, "#"), 10, 64)
	if err != nil || n <= 0 {
		return ref, nil
	}
	res, err := b.ListItems(ctx, connect.NewRequest(&v1.ListThreadItemsRequest{ThreadId: threadID}))
	if err != nil {
		return "", err
	}
	for _, it := range res.Msg.GetSnapshot().GetItems() {
		if it.GetOrdinal() == n {
			return it.GetId(), nil
		}
	}
	return "", connect.NewError(connect.CodeNotFound, fmt.Errorf("thread %s has no message #%d", threadID, n))
}
