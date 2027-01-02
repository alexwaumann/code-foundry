package command

import (
	"context"
	"errors"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/store/request"
)

// terminalTextAsk is terminal.text's question for a sandboxed thread that reads a terminal other
// than its own command's: the user's terminals hold what they typed and saw
// (request/reads.go). A yes gives the text once, in the thread's wake; "allow in this thread"
// lets this call through from then on.
func (r *Registry) terminalTextAsk(ctx context.Context, c Context, a Args) (*request.Ask, error) {
	return r.askToReadTerminal(ctx, c, a.String("terminal"))
}

// askToReadTerminal is the question for a read of terminal, nil when the read is let through or
// refuses it itself.
func (r *Registry) askToReadTerminal(ctx context.Context, c Context, terminal string) (*request.Ask, error) {
	r.mu.RLock()
	queue := r.queue
	r.mu.RUnlock()
	switch {
	case terminal == "":
		return nil, nil // the read refuses it
	case queue == nil:
		return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("reading this terminal asks the user first, and nothing here can ask them"))
	}
	q, err := queue.ReadAsk(ctx, c.CallerThreadID, terminal)
	if q != nil && !c.Agent && c.Origin == OriginPage {
		// The app's dialog shows the title and the note alone.
		q.Title, q.Note = "Let this page read your terminal?", q.Summary+".\n\n"+q.Note
	}
	return q, err
}
