package command

import (
	"context"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// threadPin is thread.pin: pin a thread to the top of the GUI's thread list, or unpin
// it with --pinned=false.
func threadPin(b ThreadBackend, idArg ArgSpec) Command {
	return Command{
		Name:        "thread.pin",
		JSON:        NoJSON,
		Title:       "Pin or Unpin Thread",
		Description: "Pin a thread to the top of the thread list, or unpin it.",
		Category:    "Thread",
		Args: []ArgSpec{
			positional(idArg),
			{Name: "pinned", Type: Bool, Required: true, Description: "Pin (true) or unpin (false)"},
		},
		When: hasThread,
		Run: func(ctx context.Context, c Context, a Args) (Result, error) {
			res, err := b.Pin(ctx, connect.NewRequest(&v1.PinThreadRequest{Id: a.String("id"), Pinned: a.Bool("pinned"), ByThreadId: askingThread(c)}))
			if err != nil {
				return Result{}, err
			}
			s := res.Msg.GetThread()
			verb := "unpinned"
			if s.GetPinned() {
				verb = "pinned"
			}
			return Result{Message: verb + " thread " + threadLabel(s)}, nil
		},
	}
}
