package thread

import (
	"fmt"
	"maps"
	"slices"
	"strings"
)

// notPending is Respond's error for a request that is not pending. When the thread's
// items keep the request, it says how it was resolved ("allowed (allow)", "cancelled:
// withdrawn by Claude"), so a caller that raced another answer, or retried its own,
// learns what happened rather than only that nothing is pending. sentinel is the error
// it wraps (ErrNotFound from a running thread, ErrFailedPrecondition from a stopped
// one), unchanged from the bare message; why is added to that bare message.
func notPending(sentinel error, log *threadLog, threadID, requestID, why string) error {
	if log != nil {
		if r, ok := log.request(requestID); ok && r.State != RequestPending {
			return fmt.Errorf("%w: request %s on thread %s is no longer pending: %s", sentinel, requestID, threadID, resolution(r))
		}
	}
	return fmt.Errorf("%w: no pending request %s on thread %s%s", sentinel, requestID, threadID, why)
}

// request returns the newest request item's Request with requestID.
func (t *threadLog) request(requestID string) (Request, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, it := range slices.Backward(t.items) {
		if it.Request != nil && it.Request.RequestID == requestID {
			return *it.Request, true
		}
	}
	return Request{}, false
}

// resolution is a resolved request's outcome in words: "allowed (allow_session)",
// `answered "Which?": b`, "denied (deny): not now", "cancelled: withdrawn by Claude".
func resolution(r Request) string {
	out := string(r.State)
	if r.State == RequestAllowed && len(r.Answers) > 0 {
		var parts []string
		for _, q := range slices.Sorted(maps.Keys(r.Answers)) {
			parts = append(parts, fmt.Sprintf("%q: %s", q, r.Answers[q]))
		}
		return "answered " + strings.Join(parts, "; ")
	}
	if r.Decision != "" && r.State != RequestCancelled {
		out += " (" + r.Decision + ")"
	}
	if r.Message != "" {
		out += ": " + r.Message
	}
	return out
}
