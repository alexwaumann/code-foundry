package api

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/store/project"
)

// orderFixture drives the hub directly: its sources' buses stay silent, and a test numbers
// events itself, from inside a stream's send, so what is queued when the stream reads its
// next event never depends on timing.
type orderFixture struct {
	t      *testing.T
	events *Events

	mu    sync.Mutex
	names map[string]string // the store: project id to name
}

func newOrderFixture(t *testing.T) *orderFixture {
	t.Helper()
	done := make(chan struct{})
	t.Cleanup(func() { close(done) })
	f := &orderFixture{t: t, names: map[string]string{}}
	f.events = NewEvents(EventsDeps{Bus: bus.New(), Project: f, Done: done})
	return f
}

func (f *orderFixture) Snapshot() *project.Snapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := &project.Snapshot{}
	for id, name := range f.names {
		out.Projects = append(out.Projects, project.Project{ID: id, Name: name})
	}
	return out
}

// put changes a project in the store, then publishes it.
func (f *orderFixture) put(id, name string) {
	f.mu.Lock()
	f.names[id] = name
	f.mu.Unlock()
	f.events.eventHub().publish(v1.EventSource_EVENT_SOURCE_PROJECT, false, &v1.Event{Event: &v1.Event_Project{Project: &v1.ProjectEvent{
		Event: &v1.ProjectEvent_ProjectUpdated{ProjectUpdated: &v1.Project{Id: id, Name: name}},
	}}})
}

// lose changes a project in the store in an event the hub's own subscription dropped.
func (f *orderFixture) lose(id, name string) {
	f.mu.Lock()
	f.names[id] = name
	f.mu.Unlock()
	f.events.eventHub().publish(v1.EventSource_EVENT_SOURCE_PROJECT, false, nil)
}

func (f *orderFixture) intent(q string) {
	f.events.eventHub().publish(v1.EventSource_EVENT_SOURCE_UI, true, &v1.Event{Event: &v1.Event_Ui{Ui: &v1.UiIntent{
		Intent: &v1.UiIntent_OpenPalette_{OpenPalette: &v1.UiIntent_OpenPalette{Query: q}},
	}}})
}

// orderClient is a client as the GUI and the CLI are: it applies what it gets and resumes
// after the last seq it applied.
type orderClient struct {
	f         *orderFixture
	sources   []v1.EventSource // empty: all
	last      uint64
	epoch     string
	names     map[string]string
	intents   []string
	snapshots int
}

// orderRounds repeats a scenario whose wrong order a random select between queues would
// show only in some runs. The right order does not depend on it.
const orderRounds = 25

var errDisconnect = errors.New("client went away")

// connect runs one stream until stop, asked after each event is applied, says to
// disconnect. onJoin runs once the stream has joined the hub and before it sends anything.
func (c *orderClient) connect(onJoin func(), stop func(ev *v1.Event) bool) {
	c.f.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	since := c.last
	if c.epoch != "" && c.epoch != c.f.events.deps.Epoch {
		since = 0 // as Watch does
	}
	err := c.f.events.stream(ctx, selectSources(c.f.events.sources(), c.sources), since, streamOut{
		joined: func() func() {
			if onJoin != nil {
				onJoin()
			}
			return func() {}
		},
		send: func(_ v1.EventSource, ev *v1.Event, _ bool) error {
			if c.epoch != ev.GetEpoch() {
				c.epoch, c.last = ev.GetEpoch(), 0
			}
			if seq := ev.GetSeq(); seq > 0 {
				if seq <= c.last {
					c.f.t.Errorf("seq %d after %d", seq, c.last)
				}
				c.last = seq
			}
			if s := ev.GetProject().GetSnapshot(); s != nil {
				c.snapshots++
				c.names = map[string]string{}
				for _, p := range s.GetProjects() {
					c.names[p.GetId()] = p.GetName()
				}
			}
			if u := ev.GetProject().GetProjectUpdated(); u != nil {
				c.names[u.GetId()] = u.GetName()
			}
			if u := ev.GetUi(); u != nil {
				c.intents = append(c.intents, u.GetOpenPalette().GetQuery())
			}
			if stop(ev) {
				return errDisconnect
			}
			return nil
		},
	})
	if !errors.Is(err, errDisconnect) {
		c.f.t.Fatalf("stream ended with %v before the client had what it waited for (last %d, names %v, intents %d)", err, c.last, c.names, len(c.intents))
	}
}

// start is the first connection: publish runs while the snapshot is being sent, so the
// client can have what it publishes only from the stream.
func (c *orderClient) start(publish func(), stop func(ev *v1.Event) bool) {
	c.f.t.Helper()
	published := false
	c.connect(nil, func(ev *v1.Event) bool {
		if !published {
			published = true
			publish()
			return false
		}
		return stop(ev)
	})
}

// catchUp reconnects and reads until a marker published after the join arrives, then
// checks that the client has the store's state.
func (c *orderClient) catchUp() {
	c.f.t.Helper()
	c.connect(func() { c.f.put("marker", "here") }, func(*v1.Event) bool { return c.names["marker"] == "here" })
	want := map[string]string{}
	for _, p := range c.f.Snapshot().Projects {
		want[p.ID] = p.Name
	}
	if fmt.Sprint(c.names) != fmt.Sprint(want) {
		c.f.t.Errorf("after the reconnect the client has %v, the store %v", c.names, want)
	}
}

func isLive(ev *v1.Event) bool { return ev.GetSeq() > 0 }

// Whatever mix of state events and intents is queued, and wherever the client disconnects,
// it got every event up to the seq it resumes from: none is skipped by the resume, and no
// intent comes twice.
func TestEventsResumeAfterEveryInterleaving(t *testing.T) {
	const events = 5
	for pattern := range 1 << events {
		for read := 1; read <= events; read++ {
			t.Run(fmt.Sprintf("%0*b/%d", events, pattern, read), func(t *testing.T) {
				f := newOrderFixture(t)
				f.put("first", "first") // seq 1
				c := &orderClient{f: f}
				var intents []string
				got := 0
				c.start(func() {
					for i := range events {
						if pattern>>i&1 == 0 {
							f.put(fmt.Sprint(i), "new")
							continue
						}
						f.intent(fmt.Sprint(i))
						if i < read {
							intents = append(intents, fmt.Sprint(i))
						}
					}
				}, func(ev *v1.Event) bool {
					if isLive(ev) {
						got++
					}
					return got == read
				})
				if want := uint64(1 + read); c.last != want {
					t.Errorf("disconnected at seq %d after %d live events, want %d", c.last, read, want)
				}
				c.catchUp()
				if c.snapshots != 1 {
					t.Errorf("%d snapshots, want the first connection's only", c.snapshots)
				}
				if !slices.Equal(c.intents, intents) {
					t.Errorf("intents %v, want %v", c.intents, intents)
				}
			})
		}
	}
}

// A stream of one source resumes across the gaps the other sources leave.
func TestEventsResumeFiltered(t *testing.T) {
	f := newOrderFixture(t)
	c := &orderClient{f: f, sources: []v1.EventSource{v1.EventSource_EVENT_SOURCE_PROJECT}}
	c.start(func() {
		f.intent("a")   // 1
		f.put("x", "1") // 2
		f.intent("b")   // 3
		f.put("x", "2") // 4
	}, isLive)
	if c.last != 2 || c.names["x"] != "1" {
		t.Fatalf("disconnected at seq %d with %v, want 2 and x=1", c.last, c.names)
	}
	c.catchUp()
	if c.snapshots != 1 || len(c.intents) != 0 {
		t.Errorf("%d snapshots and intents %v, want 1 and none", c.snapshots, c.intents)
	}
}

// A full backlog of state events leaves the intents their own places. The events that did
// not fit are made up for by a snapshot sent before anything numbered after them, so a
// client that leaves right after the intent resumes past nothing it lacks.
func TestEventsOverflowResyncsBeforeLaterIntent(t *testing.T) {
	for range orderRounds {
		testOverflowResyncsBeforeLaterIntent(t)
	}
}

func testOverflowResyncsBeforeLaterIntent(t *testing.T) {
	t.Helper()
	f := newOrderFixture(t)
	c := &orderClient{f: f}
	var want []string
	var dropped uint64
	c.start(func() {
		for i := range hubClientBuffer {
			f.put("x", fmt.Sprint(i))
		}
		f.put("y", "dropped")
		dropped = f.events.eventHub().lastSeq()
		for i := range hubTransientBuffer {
			f.intent(fmt.Sprint(i))
			want = append(want, fmt.Sprint(i))
		}
		f.intent("one too many")
	}, func(ev *v1.Event) bool {
		if ev.GetSeq() > dropped && c.names["y"] != "dropped" {
			t.Errorf("seq %d came before the resync for seq %d", ev.GetSeq(), dropped)
		}
		return len(c.intents) == hubTransientBuffer
	})
	if !slices.Equal(c.intents, want) {
		t.Errorf("intents %v, want the %d that fit, in order", c.intents, hubTransientBuffer)
	}
	if c.snapshots != 2 {
		t.Errorf("%d snapshots, want the first and one resync", c.snapshots)
	}
	c.catchUp()
	if c.snapshots != 2 {
		t.Errorf("the reconnect sent a snapshot, want a resume")
	}
}

// A flood of intents takes no place from the state events, and a read intent gives its
// place back.
func TestEventsIntentFloodKeepsState(t *testing.T) {
	f := newOrderFixture(t)
	c := &orderClient{f: f}
	c.start(func() {
		for i := range 2 * hubTransientBuffer {
			f.intent(fmt.Sprint(i))
		}
		for i := range hubClientBuffer {
			f.put("x", fmt.Sprint(i))
		}
	}, func(ev *v1.Event) bool {
		if ev.GetUi() != nil && len(c.intents) == 1 {
			f.intent("after")
		}
		return len(c.intents) > 0 && c.intents[len(c.intents)-1] == "after"
	})
	if len(c.intents) != hubTransientBuffer+1 {
		t.Errorf("%d intents, want %d", len(c.intents), hubTransientBuffer+1)
	}
	if want := fmt.Sprint(hubClientBuffer - 1); c.names["x"] != want {
		t.Errorf("x = %q at the last intent, want %s", c.names["x"], want)
	}
	if c.snapshots != 1 {
		t.Errorf("%d snapshots, want no state event dropped", c.snapshots)
	}
}

// Events the hub itself lost are resynced before a later intent is sent, and a client
// from before the gap gets snapshots.
func TestEventsHubGapResyncsBeforeLaterIntent(t *testing.T) {
	for range orderRounds {
		testHubGapResyncsBeforeLaterIntent(t)
	}
}

func testHubGapResyncsBeforeLaterIntent(t *testing.T) {
	t.Helper()
	f := newOrderFixture(t)
	f.put("x", "1") // seq 1
	behind := &orderClient{f: f, last: 1, epoch: f.events.deps.Epoch, names: map[string]string{"x": "1"}}
	c := &orderClient{f: f}
	c.connect(nil, func(*v1.Event) bool { return true }) // the snapshot
	c.last = 1
	c.connect(func() {
		f.lose("x", "2")
		f.intent("go")
	}, isLive)
	if len(c.intents) != 1 || c.names["x"] != "2" {
		t.Errorf("at the intent: intents %v, names %v; want it after x=2", c.intents, c.names)
	}
	resyncs := c.snapshots
	c.catchUp()
	if c.snapshots != resyncs {
		t.Errorf("the reconnect after the gap sent a snapshot, want a resume")
	}
	behind.catchUp()
	if behind.snapshots != 1 {
		t.Errorf("%d snapshots for a client from before the gap, want 1", behind.snapshots)
	}
}

// Another daemon's seq, and one the log no longer reaches, start over with the snapshot;
// the oldest the log does reach resumes.
func TestEventsResumeBounds(t *testing.T) {
	f := newOrderFixture(t)
	for i := range eventLogSize + 2 { // the log holds seq 3 on
		f.put("x", fmt.Sprint(i))
	}
	epoch := f.events.deps.Epoch
	for _, tt := range []struct {
		name      string
		since     uint64
		epoch     string
		snapshots int
	}{
		{"oldest in reach", 2, epoch, 0},
		{"out of reach", 1, epoch, 1},
		{"another epoch", eventLogSize, "other", 1},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f.t = t
			c := &orderClient{f: f, last: tt.since, epoch: tt.epoch, names: map[string]string{}}
			c.connect(nil, func(*v1.Event) bool { return true })
			if c.snapshots != tt.snapshots {
				t.Errorf("%d snapshots, want %d", c.snapshots, tt.snapshots)
			}
			if want := tt.since + 1; tt.snapshots == 0 && c.last != want {
				t.Errorf("resumed with seq %d, want %d", c.last, want)
			}
		})
	}
}
