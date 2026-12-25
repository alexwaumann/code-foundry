package command

import (
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicrecord"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// thread.respond on a request that is no longer pending: an agent retries its answer
// (same id) after it went through, or after the request was cancelled, or another
// answer lands between the verb's read and its own.

// requestItem is the newest permission or question item of request id in snap.
func requestItem(snap *v1.ThreadItemsSnapshot, id string) *v1.ThreadItem {
	for _, it := range slices.Backward(snap.GetItems()) {
		if r := itemRequest(it); r != nil && r.GetRequestId() == id {
			return it
		}
	}
	return nil
}

func itemRequest(it *v1.ThreadItem) *v1.ThreadRequestItem {
	if r := it.GetPermission(); r != nil {
		return r
	}
	return it.GetQuestion()
}

// respondedBefore answers thread.respond for it, a request already resolved. The same
// answer again succeeds ("already allowed") with what is still pending; another answer,
// or any answer to a cancelled request, is the command's own failure (exit 1) naming
// what it was. it is resolved (requestResolved); name is the thread's.
func respondedBefore(snap *v1.ThreadItemsSnapshot, name string, it *v1.ThreadItem, decision v1.ThreadDecision, answer string) (Result, error) {
	r := itemRequest(it)
	what := requestWhat(it)
	cannot := func(was string) (Result, error) {
		return Result{}, Failed(fmt.Errorf("request %s (%s) was already %s; it cannot be changed", r.GetRequestId(), what, was))
	}
	done := func(line string) (Result, error) {
		return Result{Message: line + "; " + stillPending(snap.GetPending(), r.GetRequestId()), JSON: pageapi.ThreadResponded{
			Item: publicrecord.Item(it, true), Pending: pendingRecords(snap, name, r.GetRequestId()),
		}}, nil
	}
	deny := decision == v1.ThreadDecision_THREAD_DECISION_DENY
	switch r.GetState() {
	case v1.ThreadRequestState_THREAD_REQUEST_STATE_CANCELLED:
		why := ""
		if r.GetMessage() != "" {
			why = " (" + r.GetMessage() + ")"
		}
		return Result{}, Failed(fmt.Errorf("request %s (%s) was cancelled%s; it can no longer be answered", r.GetRequestId(), what, why))
	case v1.ThreadRequestState_THREAD_REQUEST_STATE_DENIED:
		was := "denied"
		if r.GetMessage() != "" {
			was += ": " + r.GetMessage()
		}
		if !deny {
			return cannot(was)
		}
		return done(what + ": already " + was)
	case v1.ThreadRequestState_THREAD_REQUEST_STATE_ALLOWED:
		if it.GetQuestion() != nil {
			was := "answered"
			if len(r.GetAnswers()) > 0 {
				was = answeredLine(r.GetAnswers())
			}
			// A missing or unreadable answer is not the same answer.
			given, err := parseAnswers(answer, questionTexts(snap, it.GetId()))
			if deny || err != nil || !maps.Equal(given, r.GetAnswers()) {
				return cannot(was)
			}
			return done("already " + was)
		}
		was := "allowed (" + cmp.Or(r.GetDecision(), "allow") + ")"
		if deny {
			return cannot(was)
		}
		if decision == v1.ThreadDecision_THREAD_DECISION_ALLOW_FOR_SESSION && r.GetDecision() != "allow_session" {
			// Allowed, but Claude's suggested rule was not kept: do not say it was.
			return done(what + ": already allowed, not for the session (its rule was not kept)")
		}
		return done(what + ": already " + was)
	}
	return Result{}, fmt.Errorf("request %s is %s", r.GetRequestId(), r.GetState())
}

// requestResolved reports whether it (a request item) was answered or cancelled.
func requestResolved(it *v1.ThreadItem) bool {
	switch itemRequest(it).GetState() {
	case v1.ThreadRequestState_THREAD_REQUEST_STATE_ALLOWED, v1.ThreadRequestState_THREAD_REQUEST_STATE_DENIED,
		v1.ThreadRequestState_THREAD_REQUEST_STATE_CANCELLED:
		return true
	}
	return false
}

// requestWhat is a request's one line, as the pending list names it: "Edit README.md",
// or a question's first question.
func requestWhat(it *v1.ThreadItem) string {
	r := itemRequest(it)
	if it.GetQuestion() != nil {
		var in struct {
			Questions []struct {
				Question string `json:"question"`
			} `json:"questions"`
		}
		_ = json.Unmarshal([]byte(r.GetInputJson()), &in)
		if len(in.Questions) > 0 && in.Questions[0].Question != "" {
			return in.Questions[0].Question
		}
		return "question"
	}
	return strings.TrimSpace(cmp.Or(r.GetDisplayName(), r.GetToolName()) + " " + cmp.Or(r.GetDescription(), r.GetTitle()))
}

// pendingIDs is the tail of thread.respond's unknown-request error: the ids it could
// have meant.
func pendingIDs(pending []*v1.ThreadPendingRequest) string {
	if len(pending) == 0 {
		return "; nothing is pending"
	}
	ids := make([]string, 0, len(pending))
	for _, p := range pending {
		ids = append(ids, p.GetRequestId())
	}
	return "; pending: " + strings.Join(ids, ", ")
}
