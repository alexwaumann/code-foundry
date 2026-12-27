package command

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"text/tabwriter"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/internal/store/request"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// RequestBackend is the queue of what threads asked for and the user has to allow
// (*request.Store).
type RequestBackend interface {
	List(thread string) []request.Request
	Answer(ctx context.Context, id string, d thread.Decision) (request.Request, error)
}

var _ RequestBackend = (*request.Store)(nil)

// The decisions of request.answer.
const (
	requestAllow       = "allow"
	requestAllowThread = "allow-in-thread"
	requestDeny        = "deny"
)

// notUsers is how what only the user answers is refused to everybody else.
const notUsers = "only the user answers this, on its card in the app or with `code-foundry request answer` in a terminal of theirs"

// usersOwn refuses request req of a thread's snapshot when it is the app's own, for a caller
// who is not the user, and takes such requests off what the caller can answer: "thread respond"
// without --request then means the one that is Claude's.
func usersOwn(snap *v1.ThreadItemsSnapshot, req string) error {
	if thread.IsAppRequest(req) {
		return connect.NewError(connect.CodePermissionDenied, errors.New(notUsers))
	}
	n := len(snap.GetPending())
	snap.Pending = slices.DeleteFunc(slices.Clone(snap.GetPending()), func(p *v1.ThreadPendingRequest) bool { return thread.IsAppRequest(p.GetRequestId()) })
	if req == "" && n > 0 && len(snap.Pending) == 0 {
		return connect.NewError(connect.CodePermissionDenied, errors.New(notUsers))
	}
	return nil
}

// RegisterRequest registers request.list and request.answer.
func RegisterRequest(r *Registry, b RequestBackend) error {
	r.SetIDLister(RequestID, func(context.Context) ([]string, error) {
		if b == nil {
			return nil, nil
		}
		var ids []string
		for _, q := range b.List("") {
			ids = append(ids, q.ID)
		}
		return ids, nil
	})
	return r.RegisterAll(
		Command{
			Name:      "request.list",
			JSON:      reflect.TypeFor[pageapi.RequestListResult](),
			NoPalette: true,
			NoIndex:   true, // a thread is woken with the answer, so it has no use for a list
			ReadOnly:  true,
			Title:     "List Requests",
			Description: "List what threads asked the app to do and the user has to allow first: what waits for their answer, and what they allowed that is being done. " +
				"A thread needs no poll of it: it is woken with the result.",
			Category:     "Request",
			NoKeybinding: true,
			Args:         []ArgSpec{{Name: "thread", Type: String, ID: ThreadID, Description: "Only what this thread asked for" + IDHelp}},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				list, err := readOnce[pageapi.RequestListResult](ctx, r, uctx, "request.list", a, nil)
				if err != nil {
					return Result{}, err
				}
				return Result{Message: formatUserRequests(list.Items), JSON: list}, nil
			},
		},
		Command{
			Name: "request.answer",
			// Allows or denies a request.
			AnswersForUser: true,
			JSON:           reflect.TypeFor[pageapi.UserRequest](),
			NoPalette:      true,
			NoIndex:        true,
			Title:          "Answer Request",
			Description: "Answer what a thread asked for: allow it once, allow the same thing for the rest of the thread, or deny it. " +
				"Only for the app or a CLI outside a thread.",
			Category:     "Request",
			NoKeybinding: true,
			Args: []ArgSpec{
				{Name: "id", Type: String, Required: true, Positional: true, ID: RequestID, Description: "Request id (rq-...)" + IDHelp},
				{Name: "decision", Type: Enum, Enum: []string{requestAllow, requestAllowThread, requestDeny}, Required: true, Positional: true,
					Description: "allow (once), allow-in-thread (the same thing, until the thread is archived) or deny"},
				{Name: "message", Type: String, FileOrStdin: true, Description: "With deny: what the thread is told" + FileInput},
			},
			Run: func(ctx context.Context, uctx Context, a Args) (Result, error) {
				if !uctx.ByUser() {
					return Result{}, connect.NewError(connect.CodePermissionDenied, errors.New(notUsers))
				}
				if b == nil {
					return Result{}, connect.NewError(connect.CodeUnimplemented, errors.New("requests are not available"))
				}
				d := thread.Decision{Allow: a.String("decision") != requestDeny, ForSession: a.String("decision") == requestAllowThread, Message: strings.TrimSpace(a.String("message"))}
				if d.Allow && d.Message != "" {
					return Result{}, InvalidArg("message", "a message goes with deny")
				}
				q, err := b.Answer(ctx, a.String("id"), d)
				if err != nil {
					return Result{}, requestError(err)
				}
				return Result{Message: answeredRequest(q, d), JSON: publicrecord.UserRequest(q)}, nil
			},
		},
	)
}

func answeredRequest(q request.Request, d thread.Decision) string {
	switch {
	case d.Allow && q.State == request.Pending:
		// Recheck: what it asked about changed before the yes, which does not cover it.
		return "not done: what " + q.ID + " asks about has changed since you were asked, so it asks again: " + strings.TrimSpace(q.Title+" "+q.Note)
	case !d.Allow:
		return "denied " + q.ID + ": " + q.Summary + "; thread " + q.Thread + " is told"
	case d.ForSession:
		return "allowed " + q.ID + ", and the same for the rest of thread " + q.Thread + ": " + q.Summary
	}
	return "allowed " + q.ID + ": " + q.Summary + "; thread " + q.Thread + " is woken with the result"
}

func requestError(err error) error {
	switch {
	case errors.Is(err, request.ErrNotFound):
		return connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, request.ErrInvalid):
		return connect.NewError(connect.CodeInvalidArgument, err)
	case errors.Is(err, request.ErrClosed):
		return connect.NewError(connect.CodeUnavailable, err)
	}
	return err
}

func formatUserRequests(items []pageapi.UserRequest) string {
	if len(items) == 0 {
		return "nothing waits for the user"
	}
	var sb strings.Builder
	tw := tabwriter.NewWriter(&sb, 0, 4, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "ID\tSTATE\tTHREAD\tWHAT\tREASON")
	for _, q := range items {
		reason := q.Reason
		if reason == "" {
			reason = "-"
		}
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", q.ID, q.State, q.ThreadID, strings.Join(strings.Fields(q.Summary), " "), reason)
	}
	_ = tw.Flush()
	return strings.TrimRight(sb.String(), "\n")
}
