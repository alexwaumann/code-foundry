package main

import (
	"context"
	"fmt"
	"log/slog"
	"reflect"
	"strings"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
)

func texts(r *recentDictations) []string {
	var out []string
	for _, d := range r.all() {
		out = append(out, d.Text)
	}
	return out
}

func TestRecentDictations(t *testing.T) {
	r := &recentDictations{}
	changes := 0
	r.onChange(func() { changes++ })
	r.add(recentDictation{Text: "before dictation is on"})
	if got := r.all(); len(got) != 0 || changes != 0 {
		t.Fatalf("kept %v, %d changes", got, changes)
	}
	if _, ok := r.newest(); ok {
		t.Error("a newest of none")
	}
	r.setOn(true)
	r.add(recentDictation{Text: ""})
	for i := range recentMost + 5 {
		r.add(recentDictation{Text: fmt.Sprint(i)})
	}
	got := r.all()
	if len(got) != recentMost || got[0].Text != "24" || got[recentMost-1].Text != "5" || changes != recentMost+5 {
		t.Fatalf("%d kept, %v, %d changes", len(got), texts(r), changes)
	}
	if d, ok := r.get(got[3].ID); !ok || d.Text != got[3].Text {
		t.Errorf("get = %v, %v", d, ok)
	}
	if _, ok := r.get(1); ok {
		t.Error("the first one is still there")
	}
	if d, _ := r.newest(); d.Text != "24" {
		t.Errorf("newest %q", d.Text)
	}
	r.setOn(true) // every snapshot says so
	if len(r.all()) != recentMost {
		t.Error("cleared by a snapshot")
	}
	r.setOn(false)
	r.add(recentDictation{Text: "landing as it is turned off"})
	if len(r.all()) != 0 || changes != recentMost+6 {
		t.Errorf("kept %v, %d changes", texts(r), changes)
	}
}

// What a hold leaves behind: what landed, where it was meant to go, and nothing that the user
// threw away.
func TestHoldKeepsWhatLands(t *testing.T) {
	press, release := flagsAt(0, flagLeftAlt), flagsAt(500, 0)
	type kept struct {
		text, app string
		fate      recentFate
	}
	tests := []struct {
		name   string
		front  frontApp
		snap   func(*v1.DictationSnapshot)
		end    func(*holdRig)
		atLand func(*fakeHoldOS)
		want   []kept
	}{
		{"pasted", notesApp, nil, nil, nil, []kept{{"Heard. Said.", "Notes", fatePasted}}},
		{"into a field of ours", ownApp, func(s *v1.DictationSnapshot) { s.FieldTarget = true }, nil, nil, []kept{{"Heard. Said.", "Code Foundry", fatePasted}}},
		{"another app came to the front", notesApp, nil, nil, func(f *fakeHoldOS) { f.front = mailApp }, []kept{{"Heard. Said.", "Notes", fateCopied}}},
		{"the grant went", notesApp, nil, nil, func(f *fakeHoldOS) { f.trust = false }, []kept{{"Heard. Said.", "Notes", fateCopied}}},
		{"a password field", notesApp, nil, nil, func(f *fakeHoldOS) { f.password = true }, nil},
		{"cancelled with Escape", notesApp, nil, func(r *holdRig) { r.s.event(keyAt(400, keyCodeEscape)) }, nil, nil},
		{"a shortcut", notesApp, nil, func(r *holdRig) { r.s.event(keyAt(400, 14)) }, nil, nil},
		{"the tap went", notesApp, nil, func(r *holdRig) { r.s.tapEnded() }, nil, []kept{{"Heard. Said.", "Notes", fateLost}}},
		{"the tap went over a password field", notesApp, nil, func(r *holdRig) {
			r.os.set(func(f *fakeHoldOS) { f.password = true })
			r.s.tapEnded()
		}, nil, nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := newHoldRig(t)
			r.s.recent.setOn(true)
			r.os.set(func(f *fakeHoldOS) { f.front = tt.front })
			r.conn.phrases, r.conn.flushed = []string{"Heard."}, []string{"Said."}
			r.s.update(holdUpdate{conn: r.conn, snap: holdSnapshot(tt.snap)})
			r.s.event(press)
			r.waitTimer(t)
			if tt.end != nil {
				tt.end(r)
			} else {
				r.s.event(release)
			}
			r.wait(t)
			if tt.atLand != nil {
				r.os.set(tt.atLand)
			}
			r.land()
			var got []kept
			for _, d := range r.s.recent.all() {
				got = append(got, kept{d.Text, d.App, d.Fate})
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("kept %v, want %v", got, tt.want)
			}
		})
	}
}

// Pasting one again keeps nothing new, waits for the chord's keys, and puts the words in as they
// were.
func TestPasteAgain(t *testing.T) {
	r := newHoldRig(t)
	r.s.recent.setOn(true)
	waits := 0
	r.s.pasteWait = func(time.Duration) { waits++ }
	r.os.set(func(f *fakeHoldOS) { f.front = notesApp })
	r.s.land(pasteJob{text: "The start", pressed: notesApp})
	r.os.set(func(f *fakeHoldOS) { f.modifiers = 3 })
	waits = 0
	r.s.pasteAgain("The start", notesApp)
	if waits != 3 {
		t.Errorf("waited %d times for the keys", waits)
	}
	r.land()
	r.s.pasteAgain("The start", frontApp{})
	r.land()
	if got, want := r.log.all(), []string{"paste The start", "paste The start", "copy The start"}; !reflect.DeepEqual(got, want) {
		t.Errorf("log %q, want %q", got, want)
	}
	if n := len(r.s.recent.all()); n != 1 {
		t.Errorf("%d kept", n)
	}
}

func TestComposerDictations(t *testing.T) {
	composer := snapFor("c1", "thread:1@r1", false)
	tests := []struct {
		name string
		snap *v1.DictationSnapshot
		end  func(*composerDictations, *fakeHoldConn)
		want []string
	}{
		{"a composer's session", composer, func(_ *composerDictations, c *fakeHoldConn) { c.end([]string{" there."}) }, []string{"Hello there."}},
		{"discarded with the hold key", composer, func(d *composerDictations, c *fakeHoldConn) { d.drop(""); c.end(nil) }, nil},
		{"a hold discarded over a session the mic opened", composer, func(d *composerDictations, c *fakeHoldConn) { d.drop("c1"); c.end(nil) }, []string{"Hello"}},
		{"the host's own", snapFor("s1", overlayClientID, false), nil, nil},
		{"a script's", snapFor("s1", cliClientID, false), nil, nil},
		{"dictation is turned off before it ends", composer, func(d *composerDictations, c *fakeHoldConn) { d.recent.setOn(false); c.end(nil) }, nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			recent := &recentDictations{}
			landed := make(chan struct{}, 1)
			recent.onChange(func() { landed <- struct{}{} })
			conn := &fakeHoldConn{log: &holdLog{}, phrases: []string{"Hello"}}
			d := newComposerDictations(t.Context(), recent, slog.New(slog.DiscardHandler))
			tt.snap.Enabled = true
			d.observe(conn, tt.snap)
			d.observe(conn, tt.snap) // a snapshot for something else
			if tt.end != nil {
				for conn.open() == nil {
					time.Sleep(time.Millisecond)
				}
				tt.end(d, conn)
			}
			if tt.want != nil {
				<-landed
			} else {
				time.Sleep(20 * time.Millisecond)
			}
			if got := texts(recent); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("kept %q, want %q", got, tt.want)
			}
		})
	}
}

// open is the session stream, once somebody follows it.
func (c *fakeHoldConn) open() *fakeSessionStream {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.stream
}

// The words are in no log line, whatever happens to them.
func TestRecentWordsAreNotLogged(t *testing.T) {
	var out strings.Builder
	log := slog.New(slog.NewTextHandler(&out, &slog.HandlerOptions{Level: slog.LevelDebug}))
	r := newHoldRig(t)
	r.s.log = log
	r.s.recent.setOn(true)
	r.os.set(func(f *fakeHoldOS) { f.front = notesApp })
	r.s.land(pasteJob{text: "xylophone", pressed: notesApp})
	r.s.land(pasteJob{text: "xylophone", pressed: mailApp})
	p, _ := newPickerRig(r.s.recent)
	p.log = log
	p.open()
	p.Copy(context.Background(), r.s.recent.all()[0].ID)
	if s := out.String(); s == "" || strings.Contains(s, "xylophone") {
		t.Errorf("log:\n%s", s)
	}
}
