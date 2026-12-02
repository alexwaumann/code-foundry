package command

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

// Several subscriptions at once (docs/notes/thread-unsubscribe-several-ids.md):
// thread.unsubscribe's subscription arg is a repeatable positional id list, so
// `thread unsubscribe a b` and `thread unsubscribe a,b` both reach unsubscribeEach with
// the full ids, suffixes resolved and repeats dropped by Invoke. One id keeps the single
// call and its answer.

// UnsubscribeResult is thread.unsubscribe's --json answer given several ids: the
// subscriptions removed (each as the single-id answer's removed entries) and the ids
// whose removal failed, with why.
type UnsubscribeResult struct {
	Removed []json.RawMessage     `json:"removed"`
	Failed  []SubscriptionFailure `json:"failed"`
}

// SubscriptionFailure is one id thread.unsubscribe could not remove.
type SubscriptionFailure struct {
	ID    string `json:"id"`
	Error string `json:"error"`
}

// unsubscribeEach removes the subscriptions ids. Every id must be listed first: Invoke
// resolved the suffixes, but a full id passes resolution unchecked, so without this a
// mistyped one would fail only after the others were removed. Then each is removed past
// one that fails (a one-shot that fired meanwhile), and the failures exit 1, as the bulk
// thread verbs do (eachThread).
func unsubscribeEach(ctx context.Context, b SubscriptionBackend, ids []string) (Result, error) {
	list, err := b.ListSubscriptions(ctx, connect.NewRequest(&v1.ListThreadSubscriptionsRequest{}))
	if err != nil {
		return Result{}, err
	}
	known := make(map[string]bool, len(list.Msg.GetSubscriptions()))
	for _, s := range list.Msg.GetSubscriptions() {
		known[s.GetId()] = true
	}
	var missing []string
	for _, id := range ids {
		if !known[id] {
			missing = append(missing, id)
		}
	}
	if len(missing) > 0 {
		noun := "subscription"
		if len(missing) > 1 {
			noun += "s"
		}
		return Result{}, connect.NewError(connect.CodeNotFound, fmt.Errorf("no %s %s; removed none", noun, strings.Join(missing, ", ")))
	}
	out := UnsubscribeResult{Removed: []json.RawMessage{}, Failed: []SubscriptionFailure{}}
	var lines []string
	for _, id := range ids {
		res, err := b.Unsubscribe(ctx, connect.NewRequest(&v1.UnsubscribeThreadRequest{SubscriptionId: id}))
		if err != nil {
			out.Failed = append(out.Failed, SubscriptionFailure{ID: id, Error: err.Error()})
			continue
		}
		for _, s := range res.Msg.GetRemoved() {
			lines = append(lines, "removed "+subscriptionLine(s))
			js, err := protojson.Marshal(s)
			if err != nil {
				return Result{}, fmt.Errorf("encode subscription %s: %w", s.GetId(), err)
			}
			out.Removed = append(out.Removed, js)
		}
	}
	if len(out.Failed) == 0 {
		return Result{Message: strings.Join(lines, "\n"), JSON: out}, nil
	}
	lines = append(lines, "failed on "+plural(len(out.Failed), "subscription")+":")
	for _, f := range out.Failed {
		lines = append(lines, "  "+f.ID+": "+f.Error)
	}
	return Result{Message: strings.Join(lines, "\n"), JSON: out, ExitCode: 1}, nil
}
