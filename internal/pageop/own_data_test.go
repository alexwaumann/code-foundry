package pageop_test

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/dictate"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
	"github.com/alexwaumann/code-foundry/internal/store/memory"
	"github.com/alexwaumann/code-foundry/internal/store/search"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
)

// The app's memory, and an entry that is added.
func TestMemoryGet(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "memory")
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		d.Bus = bus.New()
		store := memory.New(memory.Options{Dir: dir, Bus: d.Bus})
		d.Memory = store
		w := watches(t, manager(t, d), "memory.get", `{}`)
		w.want("at first", `"entries":[]`)
		added, err := store.Add("Prefers tabs.", memory.Origin{ThreadID: "s-1", ThreadName: "One"})
		if err != nil {
			t.Fatal(err)
		}
		got := w.next()
		for _, want := range []string{`"id":"` + added.Entry.ID() + `"`, `"text":"Prefers tabs"`, `"threadId":"s-1"`, `"threadName":"One"`, `"injected":true`, `"createdAt":"2000-`, `"dir":"` + dir + `"`, fmt.Sprintf(`"maxEntries":%d`, memory.MaxEntries)} {
			if !strings.Contains(got, want) {
				t.Errorf("%s, want %s", got, want)
			}
		}
	})
	if _, err := os.Stat(dir); err != nil {
		t.Error(err)
	}
}

// fakeSearches is the searches that the test names.
type fakeSearches struct {
	mu   sync.Mutex
	list []search.Entry
}

func (f *fakeSearches) List() []search.Entry {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := slices.Clone(f.list)
	for i := range out {
		out[i].Hits = slices.Clone(out[i].Hits)
	}
	return out
}

func (f *fakeSearches) Get(id string) (search.Entry, error) {
	for _, e := range f.List() {
		if e.ID == id {
			return e, nil
		}
	}
	return search.Entry{}, search.ErrNotFound
}

func (f *fakeSearches) Activity() search.Activity {
	return search.Activity{Running: 1, RunningID: f.List()[0].ID}
}

func (f *fakeSearches) change(of func(*search.Entry)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	of(&f.list[0])
}

// A search that runs is followed as a whole, a burst of steps as one value, by those alone who
// follow that one or all.
func TestSearchWatches(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := threadDeps()
		threads := d.store
		threads.Put(thread.Thread{ID: "s-1", Name: "One"})
		f := &fakeSearches{list: []search.Entry{
			{ID: "a-1", Mode: search.ModeAgent, Query: "where", CreatedAt: at(1), Status: search.StatusRunning, Unseen: true},
			{ID: "f-1", Mode: search.ModeFind, Query: "what", CreatedAt: at(0), FindHits: 3},
		}}
		d.Searches = f
		m := manager(t, d.Deps)
		running, find := watches(t, m, "search.get", `{"id":"a-1"}`), watches(t, m, "search.get", `{"id":"f-1"}`)
		recent, activity := watches(t, m, "search.recent", `{}`), watches(t, m, "search.activity", `{}`)
		running.want("at first", `"mode":"SEARCH_MODE_AGENT","query":"where","createdAt":"1970-01-01T00:00:01Z","status":"SEARCH_STATUS_RUNNING"`)
		find.want("at first", `"mode":"SEARCH_MODE_FIND"`)
		recent.want("at first", `{"entries":[{"id":"a-1"`)
		activity.want("at first", `{"running":1,"runningId":"a-1"`)

		for i := range 30 {
			f.change(func(e *search.Entry) {
				e.Steps = append(e.Steps, search.Step{Index: i, Kind: search.StepSearch, Query: "q", Done: true, Hits: 2})
			})
			bus.Publish(d.Bus, search.Changed{ID: "a-1"})
			if i == 0 {
				running.want("a burst begins", `"searches":1`)
			}
		}
		running.want("in a burst", "")
		time.Sleep(100 * time.Millisecond)
		running.want("a burst ends", `"searches":30`)
		recent.want("a burst", `"searches":30`)
		find.want("another search", "")

		f.change(func(e *search.Entry) {
			e.Status, e.Answer, e.Duration = search.StatusDone, "Here [1].", 1500*time.Millisecond
			e.Hits = []search.Hit{{N: 1, ThreadID: "s-1", ThreadName: "One", ItemID: "i-1", Speaker: thread.SpeakerUser, Quote: "it is", Why: "says so"}}
		})
		bus.Publish(d.Bus, search.Changed{ID: "a-1"})
		time.Sleep(time.Second)
		got := running.next()
		for _, want := range []string{`"status":"SEARCH_STATUS_DONE"`, `"answer":"Here [1]."`, `"durationMs":1500`, `"hits":[{"n":1,"threadId":"s-1","threadName":"One"`, `"speaker":"SEARCH_SPEAKER_USER"`, `"quote":"it is"`} {
			if !strings.Contains(got, want) {
				t.Errorf("done: %s, want %s", got, want)
			}
		}
		recent.want("done", `"threadName":"One"`)

		// What a hit says of its thread is the thread's, and the store tells of neither its new
		// name nor that it is archived. That the thread works is in no hit.
		rename := func(name string, archived time.Time) {
			f.change(func(e *search.Entry) { e.Hits[0].ThreadName, e.Hits[0].Archived = name, !archived.IsZero() })
			threads.Put(thread.Thread{ID: "s-1", Name: name, ArchivedAt: archived})
			time.Sleep(time.Second)
		}
		rename("Two", time.Time{})
		running.want("the thread was renamed", `"threadName":"Two"`)
		rename("Two", at(9))
		running.want("the thread was archived", `"archived":true`)
		recent.want("a thread", `"threadName":"Two","archived":true`)
		f.change(func(e *search.Entry) { e.Hits[0].Why = "a read would show this" })
		threads.Put(thread.Thread{ID: "s-1", Name: "Two", ArchivedAt: at(9), Status: thread.StatusBusy})
		threads.Put(thread.Thread{ID: "s-2", Name: "In no hit"})
		time.Sleep(time.Second)
		running.want("what is in no hit", "")
		recent.want("what is in no hit", "")
		// The store leaves out the hits of a thread that is gone.
		f.change(func(e *search.Entry) { e.Hits = nil })
		if err := threads.Remove(t.Context(), "s-1"); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Second)
		running.want("a thread was removed", `"hits":[]`)
		if got := told(m.ReadArtifactResource(t.Context(), "search.get", `{"id":"none"}`)); got != `not-found: there is no search with the id "none"` {
			t.Error(got)
		}
	})
}

// fakeDictation is a dictation as the test has it. It counts what is read.
type fakeDictation struct {
	mu    sync.Mutex
	snap  dictation.Snapshot
	said  dictation.Transcript
	reads int
}

func (f *fakeDictation) Snapshot() dictation.Snapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.snap
}

func (f *fakeDictation) Transcript() dictation.Transcript {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	return f.said
}

func (f *fakeDictation) set(of func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	of()
}

// A page hears the words of a dictation and how it ends, and nothing at all of its sound.
func TestDictationWatches(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		d.Bus = bus.New()
		f := &fakeDictation{snap: dictation.Snapshot{
			Enabled: true, State: dictation.Failed, Error: "no disk", Model: dictation.ModelState{Name: "small", Size: 9, Download: &dictation.Progress{Received: 3, Total: 9}},
			Inputs: &dictation.Inputs{Devices: []dictate.Input{{UID: "mac", Name: "MacBook Microphone", Transport: "built_in"}}, Default: "mac"},
		}}
		d.Dictation = f
		m := manager(t, d)
		status, session := watches(t, m, "dictation.status", `{}`), watches(t, m, "dictation.session", `{}`)
		got := status.next()
		for _, want := range []string{`"state":"DICTATION_STATE_ERROR"`, `"error":"no disk"`, `"download":{"receivedBytes":3,"totalBytes":9`, `"devices":[{"uid":"mac"`, `"microphonePick":{"state":"plain"`} {
			if !strings.Contains(got, want) {
				t.Errorf("%s, want %s", got, want)
			}
		}
		session.want("before any session", `{"open":false,"phrases":[],"dropped":0}`)

		f.set(func() {
			f.snap.State, f.snap.Session = dictation.Listening, &dictation.Session{ID: "d-1", ClientID: "system", StartedAt: at(7)}
			f.said = dictation.Transcript{ID: "d-1", ClientID: "system", StartedAt: at(7)}
		})
		bus.Publish(d.Bus, dictation.Changed{})
		status.want("a session", `"session":{"id":"d-1","clientId":"system","startedAt":"1970-01-01T00:00:07Z","stopping":false}`)
		session.want("a session", `{"id":"d-1","clientId":"system","open":true`)

		time.Sleep(time.Second)
		before := f.reads
		for range 20 {
			bus.Publish(d.Bus, dictation.SessionEvent{SessionID: "d-1", Kind: dictation.SessionLevel, RMS: 0.5})
		}
		time.Sleep(time.Second)
		session.want("the level", "")
		if f.reads != before {
			t.Errorf("%d reads for the level of the microphone", f.reads-before)
		}

		f.set(func() { f.said.Phrases = []string{"Hello", " there."} })
		bus.Publish(d.Bus, dictation.SessionEvent{SessionID: "d-1", Kind: dictation.SessionPhrase, Text: " there."})
		session.want("a phrase", `"phrases":["Hello"," there."]`)
		time.Sleep(time.Second)
		f.set(func() { f.said.Reason = dictation.EndSilence })
		bus.Publish(d.Bus, dictation.SessionEvent{SessionID: "d-1", Kind: dictation.SessionEnded, Reason: dictation.EndSilence})
		session.want("the end", `"open":false,"startedAt":"1970-01-01T00:00:07Z","endReason":"DICTATION_END_REASON_SILENCE"`)
	})
}
