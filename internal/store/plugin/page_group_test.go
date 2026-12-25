package plugin_test

import (
	"context"
	"fmt"
	"maps"
	"math/rand/v2"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/slowread"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

const ms = time.Millisecond

// stock is a small store with a snapshot, as the app's own are: how many there are of each
// thing, which is a letter.
type stock struct {
	// follows is what another store does of its own because of a change (Options.CaughtUp).
	follows func()
	t       *testing.T
	bus     *bus.Bus
	m       *plugin.Manager
	mu      sync.Mutex // held while it changes, and while it publishes
	now     atomic.Pointer[map[string]int]
	shelves map[string]*shelf // the resources, by name
	last    uint64            // the last number given to a watch or a page
	deaf    sync.Mutex        // held to have the pool hear nothing
}

// counted and recounted say that there is another number of these things.
type (
	counted   struct{ things string }
	recounted struct{ things string }
)

// shelf is a resource of some of the things: "a1 b3" for a and b.
type shelf struct {
	things string
	pace   time.Duration
	again  chan struct{} // makes it read again for a reason of its own

	mu sync.Mutex
	// looks is how long a read takes until it looks at the snapshot, and writes how long it goes
	// on after that.
	looks, writes time.Duration
	network       bool // the read says that it waits for that
	fail          error
	meanwhile     func() // happens once, right before the next read looks
	reads         int
}

func (s *shelf) set(f func(*shelf)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f(s)
}

func (s *stock) read(ctx context.Context, a onBranchArgs) (value, error) {
	shelf := s.shelves[a.Branch]
	shelf.mu.Lock()
	shelf.reads++
	looks, writes, network, fail, meanwhile := shelf.looks, shelf.writes, shelf.network, shelf.fail, shelf.meanwhile
	shelf.meanwhile = nil
	shelf.mu.Unlock()
	if network {
		slowread.OnNetwork(ctx)
	}
	nap(ctx, looks)
	if meanwhile != nil {
		meanwhile()
	}
	snapshot := *s.now.Load()
	nap(ctx, writes)
	if fail != nil {
		return value{}, fail
	}
	var out []string
	for _, thing := range shelf.things {
		out = append(out, fmt.Sprint(string(thing), snapshot[string(thing)]))
	}
	return value{Text: strings.Join(out, " ")}, nil
}

func nap(ctx context.Context, d time.Duration) {
	select {
	case <-ctx.Done():
	case <-after(d):
	}
}

// after is closed when d has passed. The channel of time.After is not for these tests, where
// much happens at the same moment. In a bubble, whoever looks at that channel when it is due
// runs the timer, and the race detector of Go 1.26 crashes if the bubble runs another one
// meanwhile (go.dev/issue/78156, fixed in Go 1.27). Nor may a function be set for now.
func after(d time.Duration) <-chan struct{} {
	over := make(chan struct{})
	if d <= 0 {
		close(over)
	} else {
		time.AfterFunc(d, func() { close(over) })
	}
	return over
}

func (s *stock) changes(a onBranchArgs) []plugin.Change {
	shelf := s.shelves[a.Branch]
	concerns := func(things string) bool {
		s.deaf.Lock()
		defer s.deaf.Unlock()
		return strings.ContainsAny(shelf.things, things)
	}
	return []plugin.Change{
		plugin.Paced(shelf.pace,
			plugin.On(s.bus, func(e counted) bool { return concerns(e.things) }),
			plugin.On(s.bus, func(e recounted) bool { return concerns(e.things) })),
		plugin.From(func(ctx context.Context, changed func()) error {
			go func() {
				for {
					select {
					case <-ctx.Done():
						return
					case <-shelf.again:
						changed()
					}
				}
			}()
			return nil
		}),
	}
}

func stocked(t *testing.T, shelves map[string]*shelf) *stock {
	t.Helper()
	s := &stock{t: t, shelves: shelves}
	s.now.Store(&map[string]int{})
	for _, shelf := range shelves {
		shelf.again = make(chan struct{}, 1)
	}
	e := testOps(t, func(b *bus.Bus) []plugin.Provider {
		s.bus = b
		return []plugin.Provider{
			plugin.Watched(onBranch, fake[onBranchArgs]{read: s.read, changes: s.changes}),
			plugin.Watched(elsewhere, fake[onBranchArgs]{read: s.read, changes: s.changes}),
		}
	})
	e.opts.Operations = append(e.opts.Operations, stocking.Operation, shelving.Operation)
	e.opts.CaughtUp = func(context.Context) {
		if s.follows != nil {
			s.follows()
		}
	}
	e.start()
	s.m = e.m
	return s
}

// count has one more of each of the things.
func (s *stock) count(things string) {
	s.commit(things, bus.Of(counted{things}))
}

func (s *stock) commit(things string, events ...bus.Event) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := maps.Clone(*s.now.Load())
	for _, thing := range things {
		next[string(thing)]++
	}
	bus.Commit(s.bus, func() { s.now.Store(&next) }, events...)
}

var (
	// elsewhere is the shelves through another read, which no action of the stock changes.
	elsewhere = pageapi.NewWatch[onBranchArgs, value]("test.elsewhere", pageapi.AnyPage)
	// stocking is an action that changes the shelves as test.branch shows them.
	stocking = pageapi.NewAction[pageapi.None, pageapi.None]("test.stock", pageapi.AnyPage, onBranch.Name)
	// shelving is an action that changes no read.
	shelving = pageapi.NewAction[pageapi.None, pageapi.None]("test.shelve", pageapi.AnyPage)
)

// stockPage is a page, and what it shows of each shelf.
type stockPage struct {
	*stock
	w       *plugin.PageWatches
	session string
	ids     map[string]uint64
	shows   map[uint64]string
}

func (s *stock) page(ctx context.Context, names ...string) *stockPage {
	s.t.Helper()
	s.last++
	p := &stockPage{stock: s, session: fmt.Sprint("page ", s.last), ids: map[string]uint64{}, shows: map[uint64]string{}}
	var err error
	if p.w, err = s.m.WatchArtifactResources(ctx, p.session); err != nil {
		s.t.Fatal(err)
	}
	p.change(names)
	return p
}

// change starts to watch some, and ends the watch of others. A name that begins with ~ is the
// shelf through test.elsewhere.
func (p *stockPage) change(names []string, end ...string) {
	p.t.Helper()
	var start []plugin.PageWatch
	var over []uint64
	for _, name := range end {
		over = append(over, p.ids[name])
		delete(p.shows, p.ids[name])
		delete(p.ids, name)
	}
	for _, name := range names {
		p.last++
		p.ids[name] = p.last
		resource, shelf := onBranch.Name, name
		if rest, ok := strings.CutPrefix(name, "~"); ok {
			resource, shelf = elsewhere.Name, rest
		}
		start = append(start, plugin.PageWatch{ID: p.last, Resource: resource, ArgsJSON: shelfArgs(shelf)})
	}
	if err := p.m.ChangePageWatches(p.session, start, over); err != nil {
		p.t.Fatal(err)
	}
}

func shelfArgs(name string) string { return fmt.Sprintf(`{"repo":"o/r","branch":%q}`, name) }

// take is what one message says, "" if there is none.
func (p *stockPage) take() string {
	var said []string
	values, later := p.w.Take()
	for _, id := range later {
		for name, of := range p.ids {
			if of == id {
				said = append(said, name+" later")
			}
		}
	}
	for _, v := range values {
		_, text, _ := strings.Cut(string(v.Data), `"text":"`)
		text = strings.TrimSuffix(text, `"}`)
		if v.Err != nil {
			text += "!"
		}
		p.shows[v.ID] = text
		for name, id := range p.ids {
			if id == v.ID {
				said = append(said, name+": "+text)
			}
		}
	}
	slices.Sort(said)
	return strings.Join(said, ", ")
}

// during does f, and is every message of the time since f began, with when it came.
func (p *stockPage) during(d time.Duration, f func()) (out []string) {
	start, end := time.Now(), after(d)
	done := make(chan struct{})
	go func() { defer close(done); f() }()
	defer func() { <-done }()
	for {
		select {
		case <-p.w.Changed():
			if said := p.take(); said != "" {
				out = append(out, fmt.Sprint(time.Since(start), " ", said))
			}
		case <-end:
			return out
		}
	}
}

func (p *stockPage) want(when string, f func(), want ...string) {
	p.t.Helper()
	if got := p.during(2*time.Second, f); !slices.Equal(got, want) {
		p.t.Errorf("%s: got\n\t%s\nwant\n\t%s", when, strings.Join(got, "\n\t"), strings.Join(want, "\n\t"))
	}
}

// What a change is to a page comes in one message, and nothing else waits for it. Each shelf
// starts with a read of none of the things.
func TestPageShowsAChangeInOneMessage(t *testing.T) {
	for name, tc := range map[string]struct {
		shelves map[string]*shelf
		change  func(*stock)
		want    []string
	}{
		"the slower one is waited for, but not by others": {
			map[string]*shelf{"quick": {things: "a", looks: ms}, "slow": {things: "a", looks: 80 * ms}, "other": {things: "b", looks: 2 * ms}},
			func(s *stock) { s.count("a"); s.count("b") },
			[]string{"2ms other: b1", "80ms quick: a1, slow: a1"},
		},
		"what has changes in common": {
			map[string]*shelf{"a": {things: "a", looks: ms}, "ab": {things: "ab", looks: 40 * ms}, "b": {things: "b", looks: 2 * ms}},
			// ab is read for a, and then for b.
			func(s *stock) { s.count("a"); time.Sleep(3 * ms); s.count("b") },
			[]string{"80ms a: a1, ab: a1 b1, b: b1"},
		},
		"several events of one change": {
			map[string]*shelf{"a": {things: "a", looks: ms}, "b": {things: "b", looks: 80 * ms}},
			func(s *stock) { s.commit("ab", bus.Of(counted{"a"}), bus.Of(recounted{"b"})) },
			[]string{"80ms a: a1, b: b1"},
		},
		"a change during the read": {
			map[string]*shelf{"quick": {things: "a", looks: ms, writes: ms}, "slow": {things: "a", looks: 30 * ms}},
			// The first read of slow already finds the second change.
			func(s *stock) { s.count("a"); time.Sleep(3 * ms); s.count("a") },
			[]string{"60ms quick: a2, slow: a2"},
		},
		"one that has read before its turn": {
			map[string]*shelf{"quick": {things: "a", looks: ms}, "paced": {things: "a", looks: ms, pace: 100 * ms}},
			func(s *stock) { s.count("a"); time.Sleep(10 * ms); s.count("a") },
			[]string{"1ms paced: a1, quick: a1", "101ms paced: a2, quick: a2"},
		},
		"one that says it waits for the network": {
			map[string]*shelf{"quick": {things: "a", looks: ms}, "far": {things: "a", looks: 80 * ms, network: true}},
			func(s *stock) { s.count("a") },
			[]string{"1ms far later, quick: a1", "80ms far: a1"},
		},
		"one that fails": {
			map[string]*shelf{"quick": {things: "a", looks: ms}, "broken": {things: "a", looks: 80 * ms}},
			func(s *stock) {
				s.shelves["broken"].set(func(f *shelf) { f.fail = pageapi.Errorf(pageapi.Unavailable, "offline") })
				s.count("a")
			},
			[]string{"80ms broken: a0!, quick: a1"},
		},
		"events that were missed": {
			map[string]*shelf{"quick": {things: "a", looks: ms}, "slow": {things: "a", looks: 80 * ms}, "other": {things: "b", looks: ms}},
			func(s *stock) {
				s.deaf.Lock()
				defer s.deaf.Unlock()
				// What was taken in before the pool was held up, and a full queue.
				for range 2*bus.DefaultQueue + 1 {
					bus.Publish(s.bus, counted{"c"})
				}
				s.count("a")
			},
			// Any of them may have been about b.
			[]string{"80ms quick: a1, slow: a1"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				s := stocked(t, tc.shelves)
				p := s.page(t.Context(), slices.Sorted(maps.Keys(tc.shelves))...)
				p.during(time.Second, func() {})
				p.want("change", func() { tc.change(s) }, tc.want...)
			})
		})
	}
}

// Nobody waits for longer than a quarter of a second. How long a read took the last time says
// nothing of the next one: a quick read after a slow one is waited for, so the two values that a
// change concerns come together again at once.
func TestPageWaitsOnlySoLong(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := stocked(t, map[string]*shelf{"quick": {things: "a", looks: ms}, "slow": {things: "a", looks: 20 * ms}})
		p := s.page(t.Context(), "quick", "slow")
		p.during(time.Second, func() {})
		change := func() { s.count("a") }
		takes := func(d time.Duration) { s.shelves["slow"].set(func(f *shelf) { f.looks = d }) }

		p.want("both are quick", change, "20ms quick: a1, slow: a1")
		takes(600 * ms)
		p.want("it has become slow", change, "250ms quick: a2, slow later", "600ms slow: a2")
		p.want("it still is", change, "250ms quick: a3, slow later", "600ms slow: a3")
		takes(20 * ms)
		p.want("it was", change, "20ms quick: a4, slow: a4")
	})
}

// Two groups that become one end when the first of them would have.
func TestPageWaitsOnlySoLongForSeveralChanges(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := stocked(t, map[string]*shelf{
			"a": {things: "a", looks: ms}, "slow a": {things: "a", looks: ms},
			"b": {things: "b", looks: ms}, "slow b": {things: "b", looks: ms},
		})
		p := s.page(t.Context(), "a", "slow a", "b", "slow b")
		p.during(time.Second, func() {})
		for _, name := range []string{"slow a", "slow b"} {
			s.shelves[name].set(func(f *shelf) { f.looks = 450 * ms })
		}
		p.want("changes", func() {
			s.count("a")
			time.Sleep(100 * ms)
			s.count("b")
			time.Sleep(100 * ms)
			s.count("ab")
		}, "250ms a: a2, b: b2, slow a later, slow b later", "450ms slow a: a2", "550ms slow b: b2")
	})
}

// A read may find a state so soon after the change that nobody has heard of the change yet.
func TestNothingIsSeenBeforeItsChange(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := stocked(t, map[string]*shelf{"quick": {things: "a"}, "slow": {things: "a", looks: 20 * ms}, "read": {things: "b"}})
		p := s.page(t.Context(), "quick", "slow")
		p.during(time.Second, func() {})
		for n := range 50 {
			s.shelves["quick"].set(func(f *shelf) { f.meanwhile = func() { s.count("a") } })
			p.want("a watch", func() { s.shelves["quick"].again <- struct{}{} }, fmt.Sprintf("20ms quick: a%[1]d, slow: a%[1]d", n+1))

			if err := s.m.PrefetchArtifactResource(t.Context(), "test.branch", shelfArgs("read")); err != nil {
				t.Fatal(err)
			}
			s.count("b")
			if got, want := string(s.m.ReadArtifactResource(t.Context(), "test.branch", shelfArgs("read")).Data), fmt.Sprintf(`"b%d"`, n+1); !strings.Contains(got, want) {
				t.Fatalf("what was prefetched before the change is an answer: %s, want %s", got, want)
			}
		}
	})
}

// A resource that changes all the time holds up nobody who has nothing to do with it, and those
// who have for no longer than the limit.
func TestPageWithAStream(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := stocked(t, map[string]*shelf{
			"text":   {things: "t", looks: ms, pace: 100 * ms},
			"row":    {things: "a", looks: ms},
			"detail": {things: "a", looks: 5 * ms},
			// Never ready: another change comes during each read.
			"all": {things: "xy", looks: 20 * ms},
			"x":   {things: "x", looks: ms},
		})
		p := s.page(t.Context(), "text", "row", "detail", "all", "x")
		p.during(time.Second, func() {})
		var rows, text, x []time.Duration
		for _, m := range p.during(time.Second, func() {
			for i := range 100 {
				s.count("t")
				s.count("xy")
				if i == 40 {
					s.count("a")
				}
				time.Sleep(10 * ms)
			}
		}) {
			at, said, _ := strings.Cut(m, " ")
			d, err := time.ParseDuration(at)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(said, "detail: a1") && strings.Contains(said, "row: a1") {
				rows = append(rows, d)
			} else if strings.Contains(said, ": a") {
				t.Errorf("one of two in %s", m)
			}
			if strings.Contains(said, "text: ") {
				text = append(text, d)
			}
			if strings.Contains(said, "x: ") {
				x = append(x, d)
			}
		}
		if len(rows) != 1 || rows[0] != 405*ms {
			t.Errorf("the two that changed once came at %v, want 405ms", rows)
		}
		if len(text) < 10 || len(text) > 11 {
			t.Errorf("text came %d times in a second, want each 100ms: %v", len(text), text)
		}
		last := time.Duration(0)
		for _, at := range append(x, time.Second) {
			if at-last > 250*ms+30*ms {
				t.Errorf("nothing of x from %v to %v", last, at)
			}
			last = at
		}
	})
}

// A watch that starts while others of its page still show the state before a change waits for
// them, wherever its value comes from, and no other does.
func TestPageJoins(t *testing.T) {
	for name, tc := range map[string]struct {
		before func(s *stock)
		joins  string
		want   []string
	}{
		"a new one":             {nil, "quick", []string{"80ms quick: a1, slow: a1"}},
		"one that others watch": {func(s *stock) { s.page(s.t.Context(), "quick") }, "quick", []string{"80ms quick: a1, slow: a1"}},
		"one that was prefetched": {func(s *stock) {
			time.Sleep(2 * ms) // after the change
			if err := s.m.PrefetchArtifactResource(s.t.Context(), "test.branch", shelfArgs("quick")); err != nil {
				s.t.Error(err)
			}
		}, "quick", []string{"80ms quick: a1, slow: a1"}},
		"one of something else": {nil, "other", []string{"11ms other: b0", "80ms slow: a1"}},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				s := stocked(t, map[string]*shelf{"quick": {things: "a", looks: ms}, "slow": {things: "a", looks: 80 * ms}, "other": {things: "b", looks: ms}})
				p := s.page(t.Context(), "slow")
				p.during(time.Second, func() {})
				p.want("join", func() {
					s.count("a")
					if tc.before != nil {
						tc.before(s)
					}
					time.Sleep(10*ms - time.Since(time.Now().Truncate(10*ms)))
					p.change([]string{tc.joins})
				}, tc.want...)
			})
		})
	}
	t.Run("nothing is outdated", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			s := stocked(t, map[string]*shelf{"quick": {things: "a", looks: ms}, "slow": {things: "a", looks: 80 * ms}})
			p := s.page(t.Context(), "slow")
			p.during(time.Second, func() { s.count("a") })
			p.want("a new one", func() { p.change([]string{"quick"}) }, "1ms quick: a1")
			p = s.page(t.Context())
			p.want("what others watch", func() { p.change([]string{"quick"}) }, "0s quick: a1")
		})
	})
}

// The changes of an action come in one message at its end, or when the limit has passed.
func TestPageShowsAnActionAtOnce(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := stocked(t, map[string]*shelf{"refs": {things: "r", looks: ms}, "counts": {things: "c", looks: ms}, "other": {things: "o", looks: ms}})
		p := s.page(t.Context(), "refs", "counts", "other")
		p.during(time.Second, func() {})
		action := func(d time.Duration) func() {
			return func() {
				done := bus.Begin(s.bus, func(e any) bool { c, ok := e.(counted); return ok && c.things != "o" })
				s.count("r")
				s.count("o")
				time.Sleep(d)
				s.count("c")
				done()
			}
		}
		p.want("action", action(40*ms), "1ms other: o1", "41ms counts: c1, refs: r1")
		p.want("a long one", action(400*ms), "1ms other: o2", "250ms refs: r2", "401ms counts: c2")
	})
}

// Those who wait for a watch that ends do not any more, and a page that ends leaves nothing
// behind. The bubble would not end with a goroutine of it left.
func TestPageEndsWhileItWaits(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := stocked(t, map[string]*shelf{"quick": {things: "a", looks: ms}, "slow": {things: "a", looks: 80 * ms}})
		p := s.page(t.Context(), "quick", "slow")
		p.during(time.Second, func() {})
		p.want("the slow one ends", func() { s.count("a"); time.Sleep(10 * ms); p.change(nil, "slow") }, "10ms quick: a1")

		ctx, end := context.WithCancel(t.Context())
		ends := s.page(ctx, "quick", "slow")
		ends.during(time.Second, func() {})
		p.change([]string{"slow"})
		p.during(time.Second, func() {})
		if got := ends.during(time.Second, func() { s.count("a"); time.Sleep(10 * ms); end() }); len(got) != 0 {
			t.Errorf("a page that had ended got %v", got)
		}
		if got := p.take(); got != "quick: a2, slow: a2" {
			t.Errorf("the other page got %q", got)
		}
		p.change(nil, "quick", "slow")
		s.count("a")
		time.Sleep(time.Second)
		for name, shelf := range s.shelves {
			was := shelf.reads
			s.count("a")
			time.Sleep(time.Second)
			if shelf.reads != was {
				t.Errorf("%s is still read", name)
			}
		}
	})
}

// A read hears as well, and leaves nothing for who was to. Where events never stop, none of
// those may be left over, or each read waits for all that came before it.
func TestNobodyPilesUpUnderAFlood(t *testing.T) {
	type drop struct{}
	var flood atomic.Bool
	var b *bus.Bus
	e := testOps(t, func(on *bus.Bus) []plugin.Provider {
		b = on
		return []plugin.Provider{plugin.Watched(onBranch, fake[onBranchArgs]{
			read: func(context.Context, onBranchArgs) (value, error) { return value{}, nil },
			changes: func(onBranchArgs) []plugin.Change {
				return []plugin.Change{plugin.On(b, func(drop) bool {
					if flood.Load() { // the next one is there before anybody can hear again
						bus.Publish(b, drop{})
					}
					return false
				})}
			}})}
	})
	e.start()
	w, err := e.m.WatchArtifactResources(t.Context(), "s")
	f := followPage(t, e.m, w, "s", err)
	f.change(nil, branch(1))
	f.next()
	flood.Store(true)
	bus.Publish(b, drop{})
	before := runtime.NumGoroutine()
	const reads = 200
	for range reads {
		if got := e.m.ReadArtifactResource(t.Context(), "test.branch", branchArgs); got.Err != nil {
			t.Fatal(got.Err)
		}
	}
	after := runtime.NumGoroutine()
	flood.Store(false)
	if after-before > reads/4 {
		t.Fatalf("%d goroutines, and %d after %d reads", before, after, reads)
	}
}

// Whatever changes and whenever it is read, a page that shows a thing twice shows one number of
// it, as long as nothing takes as long as the limit.
func TestPageNeverShowsTwoStates(t *testing.T) {
	const things = "abcdef"
	for seed := range uint64(40) {
		t.Run(fmt.Sprint(seed), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				r := rand.New(rand.NewPCG(seed, 7))
				// Whole milliseconds, so that much of it happens at the same moment, in any order.
				upTo := func(most int) time.Duration { return time.Duration(r.IntN(most+1)) * ms }
				some := func() string {
					out := ""
					for _, thing := range things {
						if r.IntN(5) == 0 {
							out += string(thing)
						}
					}
					return out + string(things[r.IntN(len(things))])
				}
				shelves := map[string]*shelf{}
				for i := range 8 {
					shelves[fmt.Sprint("shelf", i)] = &shelf{things: some(), looks: upTo(15), writes: upTo(r.IntN(16)),
						pace: []time.Duration{0, 50 * ms, 100 * ms}[r.IntN(3)]}
				}
				names := slices.Sorted(maps.Keys(shelves))
				s := stocked(t, shelves)
				p := s.page(t.Context(), names[:5]...)

				messages := 0
				agrees := func() {
					t.Helper()
					if p.take() == "" {
						return
					}
					messages++
					is := map[byte]string{}
					for _, text := range p.shows {
						for fact := range strings.FieldsSeq(text) {
							if was := is[fact[0]]; was != "" && was != fact {
								t.Fatalf("message %d has %s and %s: %v", messages, was, fact, p.shows)
							}
							is[fact[0]] = fact
						}
					}
				}
				wait := func(d time.Duration) {
					for end := after(d); ; {
						select {
						case <-p.w.Changed():
							agrees()
						case <-end:
							return
						}
					}
				}
				wait(time.Second)
				for range 60 {
					// All of it is done and read again within the limit: 60ms of changes, a pace of
					// 100ms, the read under way and one more.
					for end := time.Now().Add(60 * ms); time.Now().Before(end); wait(upTo(20)) {
						name := names[r.IntN(len(names))]
						switch r.IntN(8) {
						case 0:
							if _, there := p.ids[name]; there {
								p.change(nil, name)
							} else {
								p.change([]string{name})
							}
						case 1:
							select {
							case shelves[name].again <- struct{}{}:
							default:
							}
						case 2:
							one, other := some(), some()
							s.commit(one+other, bus.Of(counted{one}), bus.Of(recounted{other}))
						default:
							s.count(some())
						}
					}
					wait(400 * ms)
					for name, id := range p.ids {
						now := *s.now.Load()
						for fact := range strings.FieldsSeq(p.shows[id]) {
							if want := fmt.Sprint(fact[:1], now[fact[:1]]); fact != want {
								t.Fatalf("%s has settled at %s, want %s", name, fact, want)
							}
						}
					}
				}
				if messages < 60 {
					t.Errorf("only %d messages", messages)
				}
			})
		})
	}
}
