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
func TestMemoryList(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "memory")
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		d.Bus = bus.New()
		store := memory.New(memory.Options{Dir: dir, Bus: d.Bus})
		d.Memory = store
		w := watches(t, manager(t, d), "memory.list", `{}`)
		w.want("at first", `"items":[]`)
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
		running, find := watches(t, m, "search.list", `{"search":"a-1"}`), watches(t, m, "search.list", `{"search":"f-1"}`)
		recent := watches(t, m, "search.list", `{}`)
		running.want("at first", `"mode":"agent","query":"where","createdAt":"1970-01-01T00:00:01Z","state":"running"`)
		find.want("at first", `"mode":"find"`)
		recent.want("at first", `{"items":[{"id":"a-1"`)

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
		for _, want := range []string{`"state":"done"`, `"answer":"Here [1]."`, `"durationMs":1500`, `"hits":[{"n":1,"threadId":"s-1","threadName":"One"`, `"speaker":"user"`, `"quote":"it is"`} {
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
		if got := told(m.ReadArtifactResource(t.Context(), "search.list", `{"search":"none"}`)); got != `not-found: there is no search with the id "none"` {
			t.Error(got)
		}
	})
}

// fakeDictation is a dictation as the test has it.
type fakeDictation struct {
	mu    sync.Mutex
	snap  dictation.Snapshot
	terms []dictate.Term
}

func (f *fakeDictation) Snapshot() dictation.Snapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.snap
}

func (f *fakeDictation) Vocabulary() []dictate.Term {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.terms
}

func (f *fakeDictation) set(of func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	of()
}

// A page sees that the user dictates, and neither what they say nor where it goes.
func TestDictationWatch(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		d.Bus = bus.New()
		f := &fakeDictation{snap: dictation.Snapshot{
			Enabled: true, State: dictation.Failed, Error: "no disk", Model: dictation.ModelState{Name: "small", Size: 9, Download: &dictation.Progress{Received: 3, Total: 9}},
			Inputs: &dictation.Inputs{Devices: []dictate.Input{{UID: "mac", Name: "MacBook Microphone", Transport: "built_in"}}, Default: "mac"},
		}}
		d.Dictation = f
		m := manager(t, d)
		status := watches(t, m, "dictation.status", `{}`)
		status.want("a download", `{"enabled":true,"state":"error","error":"no disk","micDenied":false,"model":{"name":"small","size":9,"downloaded":false,"download":{"receivedBytes":3,"totalBytes":9}}}`)

		f.set(func() {
			f.snap.State, f.snap.Session = dictation.Listening, &dictation.Session{ID: "d-1", ClientID: "system", StartedAt: at(7)}
		})
		bus.Publish(d.Bus, dictation.Changed{})
		status.want("a session", `"session":{"id":"d-1","startedAt":"1970-01-01T00:00:07Z","stopping":false}}`)

		time.Sleep(time.Second)
		bus.Publish(d.Bus, dictation.SessionEvent{SessionID: "d-1", Kind: dictation.SessionLevel, RMS: 0.5})
		bus.Publish(d.Bus, dictation.SessionEvent{SessionID: "d-1", Kind: dictation.SessionPhrase, Text: "Hello"})
		time.Sleep(time.Second)
		status.want("what is said", "")
		if got := m.ReadArtifactResource(t.Context(), "dictation.session", `{}`); got.Err == nil {
			t.Errorf("a page can read what the user says: %s", got.Data)
		}
	})
}

// The vocabulary is the user's to show: agents read it to correct it (docs/PLUGIN-INTERNAL.md).
func TestDictationVocabularyWatch(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		d := deps()
		d.Bus = bus.New()
		f := &fakeDictation{terms: []dictate.Term{{Spell: "Wails", Misheard: []string{"wales"}}}}
		d.Dictation = f
		m := manager(t, d)
		words := watches(t, m, "dictation.vocabulary.list", `{}`)
		words.want("the list", `{"items":[{"term":"Wails","misheard":["wales"]}]}`)

		f.set(func() { f.terms = append(f.terms, dictate.Term{Spell: "Kim", Learned: true}) })
		bus.Publish(d.Bus, dictation.VocabularyChanged{})
		words.want("a learned term", `{"term":"Kim","misheard":[],"learned":true}`)
	})
}
