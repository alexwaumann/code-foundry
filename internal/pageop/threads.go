package pageop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"sync"

	"google.golang.org/protobuf/reflect/protoreflect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/publicvalue"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// ThreadStore is what the providers use of the thread store (thread.Manager) beside the app's
// own service: what a watch reads often, or what the service has in no such form.
type ThreadStore interface {
	Snapshot() *thread.Snapshot
	Select(context.Context, thread.ListOptions) (thread.Selection, error)
	ListRemoved(context.Context, thread.ListOptions) ([]thread.RemovedThread, error)
	Transcript(ctx context.Context, id string, q thread.TranscriptQuery) (thread.TranscriptPage, error)
	Item(ctx context.Context, id, itemID string) (thread.Item, error)
	PendingItems(ctx context.Context, id string) ([]thread.Item, error)
	Subscribed(match func(thread.Subscription) bool) bool
}

// ThreadMessages are how the app's own windows get what the store has (api.ThreadMessages).
// The providers fill their results from these, so that the two say the same.
type ThreadMessages struct {
	Thread  func(thread.Thread) *v1.Thread
	Item    func(thread.Item) *v1.ThreadItem
	Agents  func([]thread.AgentRun) []*v1.ThreadAgentRun
	Removed func(thread.RemovedThread) *v1.RemovedThread
}

// Threads are the threads as pages get them.
type Threads struct {
	ThreadStore
	messages ThreadMessages

	mu   sync.Mutex
	rows map[string]threadRow
}

// threadRow is a thread and the JSON of its ThreadSummary.
type threadRow struct {
	of   thread.Thread
	json json.RawMessage
}

// NewThreads are store's threads.
func NewThreads(store ThreadStore, messages ThreadMessages) *Threads {
	return &Threads{ThreadStore: store, messages: messages, rows: map[string]threadRow{}}
}

// row is t as thread.get gives it. It is written once for every list and every page that has
// it, until the thread changes: with hundreds of threads, writing them all again whenever one
// of them does something is what a list would spend its time on. To see that a thread is as it
// was costs next to nothing, since the store shares what it did not change.
func (s *Threads) row(t thread.Thread) (json.RawMessage, error) {
	t.Depth = 0 // its place in one list
	s.mu.Lock()
	defer s.mu.Unlock()
	if r, ok := s.rows[t.ID]; ok && reflect.DeepEqual(r.of, t) {
		return r.json, nil
	}
	raw, err := plugin.EncodeResult(ThreadSummary(s.messages.Thread(t)), "thread")
	if err != nil {
		return nil, err
	}
	s.rows[t.ID] = threadRow{t, raw}
	if there := s.Snapshot().Threads; len(s.rows) > len(there) {
		s.rows = map[string]threadRow{t.ID: {t, raw}} // some were removed
	}
	return raw, nil
}

// priced is what a thread that used this would cost, as the app prices it.
func (s *Threads) priced(used []thread.UsageBucket) ([]*v1.UsageBucket, float64, bool) {
	t := s.messages.Thread(thread.Thread{Usage: used})
	return t.GetUsage(), t.GetCostUsd(), t.GetUnpriced()
}

// thread is the thread with id.
func (s *Threads) thread(id string) (thread.Thread, error) {
	t, ok := s.Snapshot().Thread(id)
	if !ok {
		return t, pageapi.Errorf(pageapi.NotFound, "no thread with the id %q", id)
	}
	return t, nil
}

// storeError is err of the thread store with the code a page gets.
func storeError(err error) error {
	code := pageapi.Failed
	switch {
	case err == nil:
		return nil
	case errors.Is(err, thread.ErrNotFound):
		code = pageapi.NotFound
	case errors.Is(err, thread.ErrInvalidArgument):
		code = pageapi.Invalid
	case errors.Is(err, thread.ErrClosed):
		code = pageapi.Unavailable
	}
	return &pageapi.Error{Code: code, Err: err}
}

// needID trims the id of a thread, which has to be there.
func needID(id *string) error {
	if *id = strings.TrimSpace(*id); *id == "" {
		return errors.New("name a thread with id")
	}
	return nil
}

// limited is how many somebody wants of a list, with a most.
func limited(limit **int32, usual, most int32) error {
	if *limit == nil {
		*limit = &usual
	}
	if **limit > most {
		return fmt.Errorf("limit is %d, and at most %d", **limit, most)
	}
	return nil
}

// onThread is a change at everything that happens to a thread itself: each change of what
// thread.get gives, and its removal.
func (d Deps) onThread(id string) plugin.Change {
	return plugin.On(d.Bus, func(e thread.Event) bool { return id == "" && threadOf(e) != "" || id != "" && threadOf(e) == id })
}

// threadOf is the thread that e is about, if it is about one.
func threadOf(e thread.Event) string {
	switch e := e.(type) {
	case thread.Updated:
		return e.Thread.ID
	case thread.Removed:
		return e.ID
	}
	return ""
}

// onThreadFact is a change when what fact says of a thread is no longer what it was, or the
// thread comes or goes: of the one with this id, or of every one that concerns takes for "". A
// thread that works is updated all the time, so a read that shows little of it listens with
// this and not with onThread. concerns is asked only about a thread whose fact changed.
func onThreadFact[T comparable](d Deps, id string, fact func(thread.Thread) T, concerns func(id string) bool) plugin.Change {
	var known map[string]T
	look := func() {
		known = map[string]T{}
		for _, t := range d.Threads.Snapshot().Threads {
			if id == "" || t.ID == id {
				known[t.ID] = fact(t)
			}
		}
	}
	// differs reports that e changed the fact, which is then known.
	differs := func(e thread.Event) bool {
		switch e := e.(type) {
		case thread.Updated:
			if id != "" && e.Thread.ID != id {
				return false
			}
			was, there := known[e.Thread.ID]
			is := fact(e.Thread)
			known[e.Thread.ID] = is
			return !there || is != was
		case thread.Removed:
			_, there := known[e.ID]
			delete(known, e.ID)
			return there
		}
		return false
	}
	return plugin.Tracked(look, plugin.On(d.Bus, func(e thread.Event) bool {
		return differs(e) && (concerns == nil || concerns(threadOf(e)))
	}))
}

// onAnswering is a change when a thread comes or goes, or can no longer be asked what its
// Claude reported since Claude Code deleted its transcript, or can again.
func (d Deps) onAnswering(id string) plugin.Change {
	return onThreadFact(d, id, func(t thread.Thread) bool { return t.TranscriptMissing && t.State == thread.StateDisconnected }, nil)
}

// onThreadLog is a change at the events of a thread's log that are of one of the kinds, such
// as thread.McpChanged{}. id is empty for those of every thread.
func (d Deps) onThreadLog(id string, kinds ...thread.ThreadEvent) plugin.Change {
	return plugin.On(d.Bus, func(e thread.ThreadEvent) bool {
		return (id == "" || e.Thread() == id) && slices.ContainsFunc(kinds, func(k thread.ThreadEvent) bool { return reflect.TypeOf(e) == reflect.TypeOf(k) })
	})
}

// named is an enum's value as a page gets it, "" for one that says nothing.
func named[T pageapi.Enum](e protoreflect.Enum) T { return closed[T](publicvalue.Of(e)) }

// closed is a word of a store as one of T's values, "" for one that T does not have. What
// Claude Code or GitHub calls something can get a new word any day, and a page then rather
// misses that field than the whole result.
func closed[T pageapi.Enum](word string) T {
	var v T
	if word = publicvalue.Word(word); slices.Contains(v.Values(), word) {
		reflect.ValueOf(&v).Elem().SetString(word)
	}
	return v
}

// allClosed is closed for each of a list, without those that T does not have.
func allClosed[T interface {
	comparable
	pageapi.Enum
}](words []string) []T {
	var none T
	var out []T
	for _, w := range words {
		if v := closed[T](w); v != none {
			out = append(out, v)
		}
	}
	return out
}

// nameValues is m in the order of its names.
func nameValues(m map[string]string) []pageapi.NameValue {
	var out []pageapi.NameValue
	for name, value := range m {
		out = append(out, pageapi.NameValue{Name: name, Value: value})
	}
	slices.SortFunc(out, func(a, b pageapi.NameValue) int { return strings.Compare(a.Name, b.Name) })
	return out
}

// cut is the start of s, at most most bytes of it and no half character.
func cut(s string, most int) (string, bool) {
	if len(s) <= most {
		return s, false
	}
	return strings.ToValidUTF8(s[:most], ""), true
}
