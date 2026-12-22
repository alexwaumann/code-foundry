package plugin_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"testing/synctest"

	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// told is all of a snapshot: the value, then what is wrong with it, then whether it was cleared.
func told(s plugin.ResourceSnapshot) string {
	out := []string{}
	if s.Data != nil {
		out = append(out, string(s.Data))
	}
	if s.Err != nil {
		out = append(out, string(plugin.ReadErrorCode(s.Err)))
	}
	if s.Cleared {
		out = append(out, "cleared")
	}
	return strings.Join(out, " ")
}

// now is what each of some watches was told last, "" for nothing new.
func now(watches ...<-chan plugin.ResourceSnapshot) []string {
	synctest.Wait()
	out := make([]string, len(watches))
	for i, ch := range watches {
		select {
		case s := <-ch:
			out[i] = told(s)
		default:
		}
	}
	return out
}

func wantTold(t *testing.T, when string, got []string, want ...string) {
	t.Helper()
	if fmt.Sprintf("%q", got) != fmt.Sprintf("%q", want) {
		t.Fatalf("%s: told %q, want %q", when, got, want)
	}
}

// What a failure leaves of the value follows from its code alone, and is the same for who was
// there before it and who joins after it, whatever they select. What was cleared stays so through
// other failures, until something is read.
func TestWatchAfterAFailure(t *testing.T) {
	failures := map[string]error{"plain": errors.New("odd")}
	for _, code := range pageapi.ErrorCodes() {
		failures[string(code)] = pageapi.Errorf(code, "%s", code)
	}
	for name, failure := range failures {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				c := newClock(t)
				c.start()
				text, number := c.follow("text"), c.follow("n")
				wantTold(t, "at first", now(text, number), `{"text":"first"}`, `{"n":1}`)

				code := plugin.ReadErrorCode(failure)
				left := func(value string, code pageapi.ErrorCode) string {
					if plugin.ReadErrorCode(failure).KeepsValue() {
						return value + " " + string(code)
					}
					return string(code) + " cleared"
				}
				c.poll("", failure)
				wantTold(t, "the failure", now(text, number, c.follow("text"), c.follow("text", "n")),
					left(`{"text":"first"}`, code), left(`{"n":1}`, code), left(`{"text":"first"}`, code), left(`{"n":1,"text":"first"}`, code))

				c.poll("", pageapi.Errorf(pageapi.Unavailable, "offline"))
				offline := []string{left(`{"text":"first"}`, pageapi.Unavailable), left(`{"n":1}`, pageapi.Unavailable)}
				wantTold(t, "offline", now(text, number), offline...)
				wantTold(t, "who joins offline", now(c.follow("text"), c.follow("text", "n")),
					left(`{"text":"first"}`, pageapi.Unavailable), left(`{"n":1,"text":"first"}`, pageapi.Unavailable))

				// The end of the failure is news also with the value of before.
				c.poll("first", nil)
				wantTold(t, "read again", now(text, number, c.follow("text")), `{"text":"first"}`, `{"n":4}`, `{"text":"first"}`)
			})
		})
	}
}

// A listener that takes nothing for a while finds the last failure alone, and is still told that
// the thing was gone before it.
func TestSlowWatchOfWhatIsGone(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		c := newClock(t)
		c.start()
		ch := c.follow("text")
		wantTold(t, "at first", now(ch), `{"text":"first"}`)
		c.poll("", pageapi.Errorf(pageapi.NotFound, "gone"))
		synctest.Wait()
		c.poll("", pageapi.Errorf(pageapi.Unavailable, "offline"))
		wantTold(t, "after both", now(ch), "unavailable cleared")
	})
}

// Nobody has the value from a producer that has ended. A failure of the next one then says
// neither that there is a value nor that there is none.
func TestValueEndsWithItsProducer(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		c := newClock(t)
		c.start()
		offline := pageapi.Errorf(pageapi.Unavailable, "offline")
		ctx, leave := context.WithCancel(t.Context())
		defer leave()
		ch, err := c.fileWatch(ctx, "test.branch", branchArgs, "text")
		if err != nil {
			t.Fatal(err)
		}
		wantTold(t, "at first", now(ch), `{"text":"first"}`)
		c.poll("", offline)
		wantTold(t, "offline", now(ch), `{"text":"first"} unavailable`)
		// While another is there, one that comes back finds the value, also in place of the last.
		other := c.follow("n")
		leave()
		wantTold(t, "remounted", now(c.follow("text"), other), `{"text":"first"} unavailable`, `{"n":1} unavailable`)

		e := newClock(t)
		e.start()
		e.err = offline
		wantTold(t, "another daemon", now(e.follow("text")), "unavailable")
	})
}

// A selection whose fields are too large has nothing and says so. The others have the new value,
// and it has its own again once that fits.
func TestSelectionOverTheLimit(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		c := newClock(t)
		c.start()
		large, small := c.follow("text", "n"), c.follow("n")
		wantTold(t, "at first", now(large, small), `{"n":1,"text":"first"}`, `{"n":1}`)
		long := strings.Repeat("x", plugin.MaxReadBytes)
		c.poll(long, nil)
		wantTold(t, "over it", now(large, small, c.follow("text")), "too-large cleared", `{"n":2}`, "too-large cleared")
		c.poll(long, nil)
		wantTold(t, "still over it", now(large, small), "", `{"n":3}`)
		// What is wrong with the resource is told to all alike.
		c.poll("", pageapi.Errorf(pageapi.Unavailable, "offline"))
		wantTold(t, "offline", now(large, small), "unavailable cleared", `{"n":3} unavailable`)
		c.poll("second", nil)
		wantTold(t, "under it", now(large, small), `{"n":5,"text":"second"}`, `{"n":5}`)
		// More than the pool holds is too large for everybody.
		c.poll(strings.Repeat("x", 16<<20), nil)
		wantTold(t, "over what is held", now(large, small), "too-large cleared", "too-large cleared")
		c.poll("third", nil)
		wantTold(t, "and back", now(large, small), `{"n":7,"text":"third"}`, `{"n":7}`)
	})
}

// A single read has a value or an error, also while a watch has both, and a prefetch is no
// answer to it if it failed.
func TestReadDuringAnOutage(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		c := newClock(t)
		c.start()
		ch := c.follow("text")
		wantTold(t, "at first", now(ch), `{"text":"first"}`)
		c.poll("", pageapi.Errorf(pageapi.Unavailable, "offline"))
		wantTold(t, "the watch", now(ch), `{"text":"first"} unavailable`)
		read := func() string { return told(c.m.ReadArtifactResource(t.Context(), "test.branch", branchArgs, "text")) }
		if got := read(); got != "unavailable" {
			t.Errorf("a read has %s", got)
		}
		if err := c.m.PrefetchArtifactResource(t.Context(), "test.branch", branchArgs); plugin.ReadErrorCode(err) != pageapi.Unavailable {
			t.Errorf("a prefetch: %v", err)
		}
		if got := read(); got != "unavailable" {
			t.Errorf("a read after a prefetch has %s", got)
		}
	})
}
