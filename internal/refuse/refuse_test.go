package refuse_test

import (
	"errors"
	"fmt"
	"testing"

	"connectrpc.com/connect"

	"github.com/alexwaumann/code-foundry/internal/refuse"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

var errStore = errors.New("failed precondition")

// A marked refusal keeps its words and what it wraps, and says its code; one that says nothing
// is left to whoever reads it, which reads it as not-applicable.
func TestCode(t *testing.T) {
	for _, tt := range []struct {
		name  string
		err   error
		words string
		code  pageapi.ErrorCode // "": says nothing
	}{
		{"passing", refuse.Passing("%w: thread %s is starting", errStore, "s-1"), "failed precondition: thread s-1 is starting", pageapi.Unavailable},
		{"not applicable", refuse.NotApplicable("%w: thread %s is archived", errStore, "s-1"), "failed precondition: thread s-1 is archived", pageapi.NotApplicable},
		{"wrapped again", fmt.Errorf("send: %w", refuse.Passing("%w: busy", errStore)), "send: failed precondition: busy", pageapi.Unavailable},
		{"not applicable over a passing one", refuse.NotApplicable("%w", refuse.Passing("%w: busy", errStore)), "failed precondition: busy", pageapi.NotApplicable},
		{"a kind wrapped by hand", fmt.Errorf("%w: plugin x is stopped (%w)", errStore, refuse.ErrPassing), "failed precondition: plugin x is stopped (not available now)", pageapi.Unavailable},
		{"changed", refuse.Changed("%w: pull request #1 has new commits", errStore), "failed precondition: pull request #1 has new commits", pageapi.Changed},
		{"changed, wrapped by hand", fmt.Errorf("%w (%w)", errStore, refuse.ErrChanged), "failed precondition (changed since it was shown)", pageapi.Changed},
		{"gone", refuse.Gone("%w: folder /w is missing", errStore), "failed precondition: folder /w is missing", pageapi.NotFound},
		{"bare", errStore, "failed precondition", ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if tt.err.Error() != tt.words {
				t.Errorf("words %q, want %q", tt.err, tt.words)
			}
			if !errors.Is(tt.err, errStore) {
				t.Error("what it wraps is lost")
			}
			code, ok := refuse.Code(tt.err)
			if code != tt.code || ok != (tt.code != "") {
				t.Errorf("code %q, %v; want %q", code, ok, tt.code)
			}
		})
	}
}

// On the wire a marked refusal is FailedPrecondition with its code beside it, never
// CodeUnavailable, which the window takes for the daemon out of reach.
func TestConnect(t *testing.T) {
	for _, tt := range []struct {
		name string
		code connect.Code
		err  error
		want connect.Code
		said pageapi.ErrorCode
	}{
		{"passing", connect.CodeUnavailable, refuse.Passing("%w: busy", errStore), connect.CodeFailedPrecondition, pageapi.Unavailable},
		{"not applicable", connect.CodeFailedPrecondition, refuse.NotApplicable("%w: archived", errStore), connect.CodeFailedPrecondition, pageapi.NotApplicable},
		{"unmarked", connect.CodeFailedPrecondition, errStore, connect.CodeFailedPrecondition, ""},
		{"not found", connect.CodeNotFound, errors.New("no thread"), connect.CodeNotFound, ""},
		{"changed", connect.CodeFailedPrecondition, refuse.Changed("%w: new commits", errStore), connect.CodeFailedPrecondition, pageapi.Changed},
		// FailedPrecondition still: the window's own checks of the code know it.
		{"gone", connect.CodeFailedPrecondition, refuse.Gone("%w: folder missing", errStore), connect.CodeFailedPrecondition, pageapi.NotFound},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ce := refuse.Connect(tt.code, tt.err)
			said, ok := refuse.WireCode(ce)
			if ce.Code() != tt.want || said != tt.said || ok != (tt.said != "") {
				t.Errorf("%v with %q, %v; want %v with %q", ce.Code(), said, ok, tt.want, tt.said)
			}
		})
	}
	if said, _ := refuse.WireCode(refuse.Said(pageapi.Failed, errStore)); said != pageapi.Failed {
		t.Errorf("Said gave %q", said)
	}
}
