package command

import (
	"context"
	"fmt"
	"reflect"
	"time"

	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// threadCompact is thread.compact: /compact for a thread at its prompt, from the
// composer's chip and the thread info card's row.
func threadCompact(b ThreadBackend) Command {
	return Command{
		Name: "thread.compact",
		Page: &PageAction{
			Changes: []string{"layout.get", "mcp.list", "notification.list", "thread.list", "thread.read"},
			// As thread.send: a stopped thread's Claude starts first, and gets 15 s for that.
			Takes: time.Minute,
		},
		JSON:        reflect.TypeFor[pageapi.TranscriptItem](),
		Title:       "Compact Thread",
		Description: "Send /compact to a thread; a stopped one starts with it. Refused mid-turn.",
		Category:    "Thread",
		Args:        []ArgSpec{positional(threadArg())},
		When:        hasThread,
		Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
			id := a.String("thread")
			item, err := b.Compact(ctx, id)
			if err != nil {
				return Result{}, err
			}
			msg := "compacting thread " + id
			if n := item.GetOrdinal(); n > 0 {
				msg += fmt.Sprintf(" (#%d); %s", n, sendNext(ctx, b, uctx.CallerThreadID, id, n))
			}
			return Result{Message: msg, JSON: publicrecord.Item(item, true)}, nil
		},
	}
}
