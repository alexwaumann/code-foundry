package command

import (
	"context"
	"encoding/json"

	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// terminalReadAsk is data.read's question for a sandboxed thread that reads a terminal other
// than its own command's: the user's terminals hold what they typed and saw
// (request/reads.go). A yes gives the text once, in the thread's wake; "allow in this thread"
// lets this call through from then on. Every other resource asks nothing.
func (r *Registry) terminalReadAsk(ctx context.Context, c Context, a Args) (*request.Ask, error) {
	if a.String("resource") != pageapi.TerminalText.Name {
		return nil, nil
	}
	var target pageapi.TerminalTarget
	if args := a.String("args"); args != "" {
		if err := json.Unmarshal([]byte(args), &target); err != nil {
			return nil, InvalidArg("args", "%v", err)
		}
	}
	r.mu.RLock()
	queue := r.queue
	r.mu.RUnlock()
	if target.Terminal == "" || queue == nil {
		return nil, nil // the read refuses it
	}
	q, err := queue.ReadAsk(ctx, c.CallerThreadID, target.Terminal)
	if q != nil && !c.Agent && c.Origin == OriginPage {
		// The app's dialog shows the title and the note alone.
		q.Title, q.Note = "Let this page read your terminal?", q.Summary+".\n\n"+q.Note
	}
	return q, err
}
