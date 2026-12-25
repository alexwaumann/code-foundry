package plugin_test

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
)

// settle waits as the window does for the result of an action that ends now, and then is what
// the page was told in the messages up to the one that has to come first.
func (p *stockPage) settle() (after time.Duration, told string) {
	p.t.Helper()
	return p.settleSince(time.Time{})
}

// settleSince is settle for an action that began at began.
func (p *stockPage) settleSince(began time.Time) (after time.Duration, told string) {
	p.t.Helper()
	start := time.Now()
	number, err := p.m.SettlePageWatches(p.t.Context(), p.session, began, "")
	if err != nil {
		p.t.Error(err)
	}
	after = time.Since(start)
	if was := p.w.Taken(); was < number {
		told = p.take()
	}
	if got := p.w.Taken(); got != number {
		p.t.Errorf("the page has %d messages, and is to wait for message %d", got, number)
	}
	return after, told
}

// When an action is done, its page waits until it was told what the action changed, and for
// nothing else.
func TestPageSettles(t *testing.T) {
	anything := []string{"anything"}
	for name, tc := range map[string]struct {
		shelves map[string]*shelf
		act     func(*stockPage)
		after   time.Duration
		told    string
		later   []string // what comes in the two seconds from then on
	}{
		"three resources that it changes": {
			map[string]*shelf{"a": {things: "a", looks: ms}, "b": {things: "b", looks: 30 * ms}, "ac": {things: "ac", looks: 200 * ms}, "other": {things: "o", looks: 500 * ms}},
			func(p *stockPage) { p.count("a"); p.count("b"); p.count("c") },
			200 * ms, "a: a1, ac: a1 c1, b: b1", nil,
		},
		"nothing that the page watches": {
			map[string]*shelf{"a": {things: "a", looks: ms}},
			func(p *stockPage) { p.count("b") },
			0, "", nil,
		},
		"nothing that shows": {
			map[string]*shelf{"a": {things: "a", looks: 30 * ms}},
			func(p *stockPage) { p.commit("", bus.Of(counted{"a"})) },
			30 * ms, "", nil,
		},
		"one whose next read is a while off": {
			map[string]*shelf{"a": {things: "a", looks: ms, pace: 500 * ms}},
			func(p *stockPage) { p.count("a"); time.Sleep(10 * ms); p.count("a") },
			ms, "a: a2", nil,
		},
		"one that is being read": {
			map[string]*shelf{"a": {things: "a", writes: 50 * ms}},
			func(p *stockPage) { p.count("a"); time.Sleep(10 * ms); p.count("a") },
			90 * ms, "a: a2", nil,
		},
		"one that waits for the network": {
			map[string]*shelf{"a": {things: "a", looks: 5 * ms}, "far": {things: "a", looks: 500 * ms, network: true}},
			func(p *stockPage) { p.count("a") },
			5 * ms, "a: a1, far later", []string{"495ms far: a1"},
		},
		// far's read from before the change waits for the network, which cannot bring the change.
		// The next one begins at once in its place; this one has the change at hand, and is
		// waited for.
		"one whose read from before waits for the network, and the next one does not": {
			map[string]*shelf{"a": {things: "a", looks: ms}, "far": {things: "a", looks: ms, writes: 500 * ms, network: true}},
			func(p *stockPage) {
				p.shelves["far"].again <- struct{}{}
				time.Sleep(10 * ms)
				p.shelves["far"].set(func(f *shelf) { f.network, f.writes = false, 0 })
				p.count("a")
			},
			ms, "a: a1, far: a1", nil,
		},
		// The next one waits for the network too, and is not waited for. What the one from before
		// read never comes.
		"one whose read from before waits for the network, and the next one too": {
			map[string]*shelf{"a": {things: "a", looks: ms}, "far": {things: "a", looks: ms, writes: 500 * ms, network: true}},
			func(p *stockPage) {
				p.shelves["far"].again <- struct{}{}
				time.Sleep(10 * ms)
				p.count("a")
			},
			ms, "a: a1, far later", []string{"500ms far: a1"},
		},
		"one that takes longer than anybody waits": {
			map[string]*shelf{"a": {things: "a", looks: ms}, "s": {things: "s", looks: 50 * ms}},
			func(p *stockPage) {
				p.shelves["s"].set(func(f *shelf) { f.looks = 1500 * ms })
				p.count("as")
			},
			time.Second, "a: a1, s later", []string{"500ms s: s1"},
		},
		"one that changes all the time": {
			map[string]*shelf{"a": {things: "a", looks: ms}, "text": {things: "t", looks: 20 * ms, pace: 100 * ms}},
			func(p *stockPage) {
				p.count("a")
				go func() {
					for range 100 {
						p.count("t")
						time.Sleep(15 * ms)
					}
				}()
				synctest.Wait()
			},
			20 * ms, "a: a1, text: t2", anything,
		},
		"a watch that has no value yet": {
			map[string]*shelf{"a": {things: "a", looks: ms}},
			func(p *stockPage) {
				p.shelves["new"] = &shelf{things: "a", writes: 50 * ms, again: make(chan struct{}, 1)}
				p.change([]string{"new"})
				time.Sleep(10 * ms)
				p.count("a")
			},
			90 * ms, "a: a1, new: a1", nil,
		},
		"one that waits with others for a longer action": {
			map[string]*shelf{"a": {things: "a", looks: ms}, "b": {things: "b", looks: ms}},
			func(p *stockPage) {
				done := bus.Begin(p.bus, func(e any) bool { _, ours := e.(counted); return ours })
				go func() { time.Sleep(60 * ms); p.count("b"); done() }()
				p.count("a")
			},
			61 * ms, "a: a1, b: b1", nil,
		},
		"one that waits with others for too long": {
			map[string]*shelf{"a": {things: "a", looks: ms}, "b": {things: "b", looks: ms}},
			func(p *stockPage) {
				done := bus.Begin(p.bus, func(e any) bool { _, ours := e.(counted); return ours })
				go func() { time.Sleep(400 * ms); p.count("b"); done() }()
				p.count("a")
			},
			250 * ms, "a: a1", []string{"151ms b: b1"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				s := stocked(t, tc.shelves)
				p := s.page(t.Context(), slices.Sorted(maps.Keys(tc.shelves))...)
				p.during(time.Second, func() {})
				tc.act(p)
				if after, told := p.settle(); after != tc.after || told != tc.told {
					t.Errorf("after %v the page has %q, want %v and %q", after, told, tc.after, tc.told)
				}
				if later := p.during(2*time.Second, func() {}); !slices.Equal(later, tc.later) && !slices.Equal(tc.later, anything) {
					t.Errorf("later came %q, want %q", later, tc.later)
				}
			})
		})
	}
}

// An action waits for what changed since it began, and not for a slow read of something else
// that was under way before: its first answer is as soon as what it changed is there.
func TestPageSettlesForWhatChangedSinceTheAction(t *testing.T) {
	for name, tc := range map[string]struct {
		since bool
		after time.Duration
		told  string
	}{
		"since the action began": {true, 20 * ms, "a: a1, list: a1"},
		"everything until now":   {false, time.Second, "a: a1, list: a1"},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				s := stocked(t, map[string]*shelf{"a": {things: "a", looks: ms}, "list": {things: "a", looks: 20 * ms}, "other": {things: "b", looks: ms}})
				p := s.page(t.Context(), "a", "list", "other")
				p.during(time.Second, func() {})
				s.shelves["other"].set(func(f *shelf) { f.looks = 1500 * ms })
				s.count("b")
				time.Sleep(ms)
				var began time.Time
				if tc.since {
					began = time.Now()
				}
				s.count("a")
				if after, told := p.settleSince(began); after != tc.after || told != tc.told {
					t.Errorf("after %v the page has %q, want %v and %q", after, told, tc.after, tc.told)
				}
			})
		})
	}
}

// Each action waits for what it has changed itself, and no page for another.
func TestPagesSettleAlone(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := stocked(t, map[string]*shelf{"a": {things: "a", looks: 30 * ms}, "b": {things: "b", looks: 30 * ms}, "slow": {things: "a", looks: 200 * ms}})
		both, slow := s.page(t.Context(), "a", "b"), s.page(t.Context(), "slow")
		both.during(time.Second, func() {})
		slow.take()

		// The same action from two pages, and another one beside it.
		s.count("a")
		type end struct {
			after time.Duration
			told  string
		}
		ends := make([]chan end, 3)
		settle := func(i int, p *stockPage) {
			ends[i] = make(chan end, 1)
			go func() {
				after, told := p.settle()
				ends[i] <- end{after, told}
			}()
		}
		settle(0, both)
		settle(1, slow)
		time.Sleep(10 * ms)
		s.count("b")
		settle(2, both)
		for i, want := range []end{{30 * ms, "a: a1"}, {200 * ms, "slow: a1"}, {30 * ms, "b: b1"}} {
			if got := <-ends[i]; got != want {
				t.Errorf("action %d: %v, want %v", i, got, want)
			}
		}
	})
}

// What a store does because of the action's change, a while after it, is the action's too.
func TestPageSettlesAfterWhatFollows(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := stocked(t, map[string]*shelf{"a": {things: "a", looks: ms}, "b": {things: "b", looks: 5 * ms}})
		p := s.page(t.Context(), "a", "b")
		p.during(time.Second, func() {})
		s.follows = func() { time.Sleep(10 * ms); s.count("b") }
		p.count("a")
		if after, told := p.settle(); after != 15*ms || told != "a: a1, b: b1" {
			t.Errorf("the page goes on after %v with %q, want 15ms with both", after, told)
		}
	})
}

// A page that ends while it waits is not held up, nor is one whose window has given up, and one
// that ends a watch hears no more of it, though a message was promised.
func TestPageEndsWhileItSettles(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := stocked(t, map[string]*shelf{"a": {things: "a", looks: ms}, "slow": {things: "s", looks: 200 * ms}})
		ctx, end := context.WithCancel(t.Context())
		p := s.page(ctx, "a", "slow")
		p.during(time.Second, func() {})
		ends := func(what string, ctx context.Context, f func()) (number uint64) {
			t.Helper()
			s.count("a")
			s.count("s")
			start := time.Now()
			go func() { time.Sleep(10 * ms); f() }()
			number, err := s.m.SettlePageWatches(ctx, p.session, time.Time{}, "")
			if err != nil {
				t.Errorf("%s: %v", what, err)
			}
			if after := time.Since(start); after != 10*ms {
				t.Errorf("%s: the page goes on after %v, want 10ms", what, after)
			}
			return number
		}
		was := p.w.Taken()
		number := ends("the slow watch ends", t.Context(), func() { p.change(nil, "slow") })
		p.change(nil, "a")
		if told := p.take(); told != "" || number != was+1 || p.w.Taken() != number {
			t.Errorf("message %d with %q, want an empty message %d", p.w.Taken(), told, number)
		}

		p.change([]string{"slow"})
		p.during(time.Second, func() {})
		window, gone := context.WithCancel(t.Context())
		ends("the window gives up", window, gone)
		p.during(time.Second, func() {})
		ends("the page ends", t.Context(), end)
		synctest.Wait()
		if _, err := s.m.SettlePageWatches(t.Context(), p.session, time.Time{}, ""); !errors.Is(err, plugin.ErrNotFound) {
			t.Errorf("a page that is over: %v", err)
		}
	})
}

// Whatever else changes meanwhile, a page that goes on after its action shows no state from
// before the action's end.
func TestPageSettlesAmongOthers(t *testing.T) {
	const things = "abcdef"
	for seed := range uint64(10) {
		t.Run(fmt.Sprint(seed), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				r := rand.New(rand.NewPCG(seed, 11))
				some := func() string {
					at := r.IntN(len(things))
					return things[at:min(len(things), at+1+r.IntN(3))]
				}
				shelves := map[string]*shelf{}
				for i := range 6 {
					shelves[fmt.Sprint("shelf", i)] = &shelf{things: some(), looks: time.Duration(r.IntN(10)) * ms,
						writes: time.Duration(r.IntN(10)) * ms, pace: []time.Duration{0, 100 * ms}[r.IntN(2)]}
				}
				names := slices.Sorted(maps.Keys(shelves))
				s := stocked(t, shelves)
				p := s.page(t.Context(), names[:4]...)
				waits := time.Duration(0)
				for range 40 {
					for range r.IntN(3) {
						s.count(some())
						time.Sleep(time.Duration(r.IntN(6)) * ms)
					}
					if name := names[r.IntN(len(names))]; p.ids[name] == 0 {
						p.change([]string{name})
					} else if r.IntN(4) == 0 {
						p.change(nil, name)
					}
					s.count(some()) // the action
					was := *s.now.Load()
					after, _ := p.settle()
					waits = max(waits, after)
					for name, id := range p.ids {
						for fact := range strings.FieldsSeq(p.shows[id]) {
							var n int
							if _, err := fmt.Sscan(fact[1:], &n); err != nil {
								t.Fatal(err)
							}
							if n < was[fact[:1]] {
								t.Fatalf("%s shows %s after an action that left %d", name, fact, was[fact[:1]])
							}
						}
					}
				}
				if waits == 0 || waits > 80*ms { // a read under way, and one more, of 18ms at most, and the rest of a group
					t.Errorf("the longest wait was %v", waits)
				}
			})
		})
	}
}

// An action's page waits only for the reads that the action declares it changes. Another read
// that changed meanwhile and is slow does not hold up the result, whether its change came just
// before the action began or just after. Without a declared action anything may be its doing.
func TestPageSettlesWhatItsActionChanges(t *testing.T) {
	for _, tc := range []struct {
		name, action string
		before       bool // the other read's change comes before the action began, not after
		after        time.Duration
	}{
		{"the other changed just before", stocking.Name, true, 20 * ms},
		{"the other changed just after", stocking.Name, false, 20 * ms},
		{"an action that changes no read", shelving.Name, false, 0},
		{"no action, the other just before", "", true, 20 * ms},
		{"no action, the other just after", "", false, time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				s := stocked(t, map[string]*shelf{"summary": {things: "a", looks: ms}, "list": {things: "a", looks: 20 * ms}, "other": {things: "b", looks: ms}})
				p := s.page(t.Context(), "summary", "list", "~other")
				p.during(time.Second, func() {})
				s.shelves["other"].set(func(f *shelf) { f.looks = 1500 * ms })
				if tc.before {
					s.count("b")
					time.Sleep(ms)
				}
				began := time.Now()
				if !tc.before {
					time.Sleep(ms)
					s.count("b")
				}
				time.Sleep(ms)
				s.count("a")
				start := time.Now()
				number, err := s.m.SettlePageWatches(t.Context(), p.session, began, tc.action)
				if err != nil {
					t.Fatal(err)
				}
				if after := time.Since(start); after != tc.after {
					t.Errorf("the reply waits %v, want %v", after, tc.after)
				}
				if tc.after == 0 {
					return
				}
				for p.w.Taken() < number {
					p.take()
				}
				if list, summary := p.shows[p.ids["list"]], p.shows[p.ids["summary"]]; list != "a1" || summary != "a1" {
					t.Errorf("the page shows list %q and summary %q when it goes on, want both a1", list, summary)
				}
			})
		})
	}
}
