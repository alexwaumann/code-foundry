package plugin_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// clock is test.branch with a text, and a number that moves with every read as the time of a
// poll does.
type clock struct {
	*env
	mu    sync.Mutex
	reads int32
	text  string
	err   error
}

func newClock(t *testing.T) *clock {
	c := &clock{text: "first"}
	c.env = withBranches(t, func(_ context.Context, a pageapi.PRBranchArgs) (value, error) {
		if a.Branch != "topic" {
			return value{}, pageapi.Errorf(pageapi.NotFound, "no such branch")
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		c.reads++
		return value{N: c.reads, Text: c.text}, c.err
	})
	return c
}

// poll has the value read again, with this text or this failure, and returns once it is.
func (c *clock) poll(text string, err error) {
	c.t.Helper()
	c.mu.Lock()
	c.text, c.err = text, err
	before := c.reads
	c.mu.Unlock()
	c.touch("topic")
	for range 3000 {
		if c.count() > before {
			return
		}
		time.Sleep(time.Millisecond)
	}
	c.t.Fatal("not read again")
}

func (c *clock) count() int32 { c.mu.Lock(); defer c.mu.Unlock(); return c.reads }

func (c *clock) follow(fields ...string) <-chan plugin.ResourceSnapshot {
	c.t.Helper()
	ch, err := c.m.WatchData(c.t.Context(), plugin.DataCall{Resource: "test.branch", Args: branchArgs, Select: fields})
	if err != nil {
		c.t.Fatal(err)
	}
	return ch
}

func wantData(t *testing.T, who string, got plugin.ResourceSnapshot, want string) {
	t.Helper()
	if got.Err != nil || string(got.Data) != want {
		t.Fatalf("%s got %s %v, want %s", who, got.Data, got.Err, want)
	}
}

// All that watch the same arguments share one producer, whatever they select. Each hears of
// its own fields only, and of every failure.
func TestSelectedWatch(t *testing.T) {
	c := newClock(t)
	board, _, _, _ := c.frontendCalls()
	board = following(board, "test.branch", branchArgs)
	board.Select = []string{"text"}

	whole, number, text := c.follow(), c.follow("n"), c.follow("text")
	inPlugin, err := c.pageWatch(t.Context(), board)
	if err != nil {
		t.Fatal(err)
	}
	next := func(all, n, txt string) {
		t.Helper()
		wantData(t, "all of it", snapshot(t, whole), all)
		wantData(t, "the number", snapshot(t, number), n)
		if txt == "" {
			return
		}
		one, two := snapshot(t, text), snapshot(t, inPlugin)
		wantData(t, "the text", one, txt)
		wantData(t, "the text in a plugin", two, txt)
		if &one.Data[0] != &two.Data[0] {
			t.Error("the same fields were taken out twice")
		}
	}
	next(`{"n":1,"text":"first"}`, `{"n":1}`, `{"text":"first"}`)
	// What follows only the text hears nothing of these two, or its next value would be "first".
	c.poll("first", nil)
	next(`{"n":2,"text":"first"}`, `{"n":2}`, "")
	c.poll("first", nil)
	next(`{"n":3,"text":"first"}`, `{"n":3}`, "")
	c.poll("second", nil)
	next(`{"n":4,"text":"second"}`, `{"n":4}`, `{"text":"second"}`)

	c.poll("second", errors.New("offline"))
	for i, ch := range []<-chan plugin.ResourceSnapshot{whole, number, text, inPlugin} {
		kept := []string{`{"n":4,"text":"second"}`, `{"n":4}`, `{"text":"second"}`, `{"text":"second"}`}[i]
		wantKept(t, snapshot(t, ch), kept, pageapi.Failed, "offline")
	}
	// The same failure again is no news, and the end of it is, also with the text of before.
	c.poll("second", errors.New("offline"))
	c.poll("second", nil)
	next(`{"n":7,"text":"second"}`, `{"n":7}`, `{"text":"second"}`)

	wantData(t, "a late listener", snapshot(t, c.follow("text", "text")), `{"text":"second"}`)
	wantData(t, "a late one of both", snapshot(t, c.follow("text", "n")), `{"n":7,"text":"second"}`)
	if c.count() != 7 {
		t.Errorf("%d reads, want one for each change", c.count())
	}
}

// The last to select something leaves, and the others go on.
func TestSelectedWatchEnds(t *testing.T) {
	c := newClock(t)
	c.start()
	ctx, leave := context.WithCancel(t.Context())
	defer leave()
	gone, err := c.fileWatch(ctx, "test.branch", branchArgs, "text")
	if err != nil {
		t.Fatal(err)
	}
	stays := c.follow("n")
	wantData(t, "the one that leaves", snapshot(t, gone), `{"text":"first"}`)
	wantData(t, "the one that stays", snapshot(t, stays), `{"n":1}`)
	leave()
	waitClosed(t, gone)
	c.poll("second", nil)
	wantData(t, "the one that stays", snapshot(t, stays), `{"n":2}`)
	wantData(t, "a new one", snapshot(t, c.follow("text")), `{"text":"second"}`)
	if c.count() != 2 {
		t.Errorf("%d reads", c.count())
	}
}

// A single read takes a selection too. What was prefetched is whole, so it serves any.
func TestSelectedRead(t *testing.T) {
	c := newClock(t)
	board, _, _, _ := c.frontendCalls()
	board = following(board, "test.branch", branchArgs)
	board.Select = []string{"text"}
	got, err := c.m.CallFrontend(t.Context(), board)
	wantData(t, "a plugin's page", plugin.ResourceSnapshot{Data: got.JSON, Err: err}, `{"text":"first"}`)
	wantData(t, "a file", c.m.ReadArtifactResource(t.Context(), "test.branch", branchArgs, "n"), `{"n":2}`)

	ahead := func() {
		t.Helper()
		if err := c.m.PrefetchArtifactResource(t.Context(), "test.branch", branchArgs); err != nil {
			t.Fatal(err)
		}
	}
	ahead()
	wantData(t, "a read of what is there", c.m.ReadArtifactResource(t.Context(), "test.branch", branchArgs, "n"), `{"n":3}`)
	ahead()
	wantData(t, "a watch of what is there", snapshot(t, c.follow("n")), `{"n":4}`)
	if c.count() != 4 {
		t.Errorf("%d reads", c.count())
	}
}

// A path that is not declared is refused by its name, before anything is read. An action has
// no fields to select.
func TestSelectionIsRefused(t *testing.T) {
	c := newClock(t)
	board, _, _, _ := c.frontendCalls()
	board = following(board, "test.branch", branchArgs)
	board.Select = []string{"n", "txet"}
	const why = `test.branch has no field "txet" to select`
	_, err := c.m.CallFrontend(t.Context(), board)
	wantFailure(t, plugin.ResourceSnapshot{Err: err}, pageapi.Invalid, why)
	_, err = c.pageWatch(t.Context(), board)
	wantFailure(t, plugin.ResourceSnapshot{Err: err}, pageapi.Invalid, why)
	wantFailure(t, c.m.ReadArtifactResource(t.Context(), "test.branch", branchArgs, board.Select...), pageapi.Invalid, why)
	_, err = c.fileWatch(t.Context(), "test.branch", branchArgs, board.Select...)
	wantFailure(t, plugin.ResourceSnapshot{Err: err}, pageapi.Invalid, why)
	if c.count() != 0 {
		t.Errorf("%d reads", c.count())
	}
	board.Select, board.ReadOnly = []string{"n"}, false
	if _, err := c.m.CallFrontend(t.Context(), board); !errors.Is(err, plugin.ErrInvalidArgument) {
		t.Errorf("an action with a selection: %v", err)
	}
}
