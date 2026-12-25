package pageapi

import "time"

// What threads asked the app to do that only the user can allow.
var (
	// RequestList is request.list.
	RequestList = watch[RequestListArgs, RequestListResult]("request.list", AnyPage, "What threads asked the app to do and the user has to allow first, the oldest first: what waits for their answer, and what they allowed that is being done now. Only the user answers one. A question of Claude itself is in pending of thread.list, and so is one of these while it waits.")
)

// RequestListArgs narrow request.list.
type RequestListArgs struct {
	Thread string `json:"thread,omitempty" doc:"Only what this thread asked for, by its id."`
}

// RequestListResult is request.list's result.
type RequestListResult struct {
	Items []UserRequest `json:"items"`
}

// UserRequest is something that a thread asked the app to do and the user has to allow first.
type UserRequest struct {
	ID         string       `json:"id"`
	ThreadID   string       `json:"threadId" doc:"The thread that asked."`
	Action     string       `json:"action" doc:"What it called, such as terminal.new."`
	State      RequestState `json:"state"`
	Title      string       `json:"title" doc:"The question, as the user reads it."`
	Summary    string       `json:"summary" doc:"It in one line."`
	Command    string       `json:"command,omitempty" doc:"The command line that would run. It can hold a secret that the thread wrote there."`
	Text       string       `json:"text,omitempty" doc:"What the user reads that is not a command line, such as the prompt of a thread that it would start. It can hold a secret that the thread wrote there."`
	Reason     string       `json:"reason,omitempty" doc:"What the thread says it is for."`
	Note       string       `json:"note,omitempty" doc:"What comes of a yes."`
	InThread   bool         `json:"inThread,omitempty" doc:"The user can also allow it for the rest of the thread."`
	TerminalID string       `json:"terminalId,omitempty" doc:"The terminal that the command runs in, once it does."`
	CreatedAt  time.Time    `json:"createdAt,omitzero"`
}

// RequestState is how far a request is.
type RequestState string

// The states of a request.
const (
	// RequestPending waits for the user.
	RequestPending RequestState = "pending"
	// RequestRunning was allowed and is being done.
	RequestRunning RequestState = "running"
)

func (RequestState) Values() []string {
	return []string{string(RequestPending), string(RequestRunning)}
}
