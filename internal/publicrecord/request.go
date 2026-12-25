package publicrecord

import (
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// UserRequest is q, which waits for the user or runs, for request.list and the commands.
func UserRequest(q request.Request) pageapi.UserRequest {
	out := pageapi.UserRequest{
		ID: q.ID, ThreadID: q.Thread, Action: q.Action, State: pageapi.RequestPending, Title: q.Title, Summary: q.Summary,
		Command: q.Command, Text: q.Text, Reason: q.Reason, Note: q.Note, InThread: q.InThread, TerminalID: q.TerminalID, CreatedAt: q.CreatedAt,
	}
	if q.State != request.Pending {
		out.State = pageapi.RequestRunning
	}
	return out
}
