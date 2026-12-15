package pageop

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
	"unicode/utf8"
)

func TestFlight(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var f flight[int]
		var runs, ended atomic.Int32
		compute := func(ctx context.Context) (int, error) {
			n := int(runs.Add(1))
			select {
			case <-time.After(10 * time.Second):
				return n, nil
			case <-ctx.Done():
				ended.Add(1)
				return 0, ctx.Err()
			}
		}
		type answer struct {
			v   int
			err error
		}
		ask := func(key string, limit time.Duration) <-chan answer {
			out := make(chan answer, 1)
			go func() {
				ctx, cancel := context.WithTimeout(t.Context(), limit)
				defer cancel()
				v, err := f.do(ctx, key, compute)
				out <- answer{v, err}
			}()
			synctest.Wait()
			return out
		}

		// One run for both, which goes on when the one that started it gives up.
		first, second, other := ask("a", 5*time.Second), ask("a", time.Minute), ask("b", time.Minute)
		if a := <-first; !errors.Is(a.err, context.DeadlineExceeded) {
			t.Errorf("who waited 5 s got %+v", a)
		}
		if a := <-second; a != (answer{v: 1}) {
			t.Errorf("who stayed got %+v", a)
		}
		if a := <-other; a != (answer{v: 2}) || runs.Load() != 2 || ended.Load() != 0 {
			t.Errorf("another key got %+v, %d runs, %d cancelled", a, runs.Load(), ended.Load())
		}

		// A run that nobody waits for any more is cancelled, and who asks next starts anew.
		gone := ask("a", time.Second)
		<-gone
		synctest.Wait()
		if ended.Load() != 1 {
			t.Error("an abandoned run goes on")
		}
		if a := <-ask("a", time.Minute); a != (answer{v: 4}) {
			t.Errorf("after an abandoned run: %+v", a)
		}

		if _, err := f.do(t.Context(), "a", func(context.Context) (int, error) { panic("boom") }); err == nil {
			t.Error("a panic is a success")
		}
		if len(f.running) != 0 {
			t.Errorf("%d runs left", len(f.running))
		}
	})
}

func TestFit(t *testing.T) {
	for name, text := range map[string]string{
		"plain":      strings.Repeat("a", 1<<20),
		"escapes":    strings.Repeat("\x01", 1<<20),
		"at the end": strings.Repeat("a", 1<<19) + strings.Repeat("\x01", 1<<19),
		"wide":       strings.Repeat("é\x01", 1<<19),
		"empty":      "",
	} {
		got := fit([]byte(text))
		raw, _ := json.Marshal(string(got))
		if len(raw) > 2<<20 || !utf8.Valid(got) || !strings.HasPrefix(text, string(got)) {
			t.Errorf("%s: %d bytes, %d as JSON", name, len(got), len(raw))
		}
		if name == "plain" && len(got) != len(text) || name == "escapes" && len(raw) < 1<<20 {
			t.Errorf("%s: cut to %d bytes", name, len(got))
		}
	}
	for in, want := range map[string]string{"aé": "aé", "a\xc3": "a", "a\xe2\x82": "a", "a": "a", "": "", "\x80\x80": "\x80\x80"} {
		if got := string(wholeRunes([]byte(in))); got != want {
			t.Errorf("%q: %q", in, got)
		}
	}
}
