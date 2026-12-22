package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"reflect"
	"strings"
	"testing"
	"time"
)

// fakePickerPanel logs the window's calls, and what its page is sent without the words.
type fakePickerPanel struct {
	log  *holdLog
	sent []*pickerData // nil for the page being emptied
}

func (p *fakePickerPanel) prepare() { p.log.add("prepare") }
func (p *fakePickerPanel) show() bool {
	p.log.add("show")
	return true
}
func (p *fakePickerPanel) hide() { p.log.add("hide") }
func (p *fakePickerPanel) exec(js string) {
	arg := strings.TrimSuffix(strings.TrimPrefix(js, "window.cfPicker?.("), ")")
	var d *pickerData
	if err := json.Unmarshal([]byte(arg), &d); err != nil {
		p.log.add("bad js: " + js)
	}
	p.sent = append(p.sent, d)
	if d == nil {
		p.log.add("empty the page")
	} else {
		p.log.add("send")
	}
}

type pickerRig struct {
	log    *holdLog
	panel  *fakePickerPanel
	caller string
	copy   error
	due    func()
}

func newPickerRig(recent *recentDictations) (*PickerService, *pickerRig) {
	log := &holdLog{}
	r := &pickerRig{log: log, panel: &fakePickerPanel{log: log}, caller: pickerName}
	p := NewPickerService(recent, slog.New(slog.DiscardHandler))
	p.panel = r.panel
	p.frontmost = func() frontApp { return notesApp }
	p.paste = func(text string, into frontApp) { log.add("paste " + text + " into " + into.Name) }
	p.copyText = func(text string) error { log.add("copy " + text); return r.copy }
	p.chord = func() string { return "alt+shift+v" }
	p.caller = func(context.Context) string { return r.caller }
	p.after = func(_ time.Duration, f func()) { r.due = f }
	return p, r
}

func TestPicker(t *testing.T) {
	ctx := context.Background()
	drawn := func(p *PickerService) { p.open(); p.Drawn(ctx, p.round) }
	tests := []struct {
		name string
		do   func(*PickerService, *pickerRig)
		want []string
	}{
		{"shows once the page has drawn", func(p *PickerService, _ *pickerRig) { drawn(p) }, []string{"prepare", "send", "show"}},
		{"open twice", func(p *PickerService, _ *pickerRig) { drawn(p); p.open() }, []string{"prepare", "send", "show"}},
		{"a page that loads after it was sent the list", func(p *PickerService, _ *pickerRig) { p.open(); p.Ready(ctx); p.Drawn(ctx, 1) }, []string{"prepare", "send", "send", "show"}},
		{"a page that loads while it is closed", func(p *PickerService, _ *pickerRig) { p.Ready(ctx) }, nil},
		{"a page that never draws", func(p *PickerService, r *pickerRig) { p.open(); r.due(); p.Drawn(ctx, 1) }, []string{"prepare", "send", "hide", "empty the page"}},
		{"the wait is over and it shows", func(p *PickerService, r *pickerRig) { drawn(p); r.due() }, []string{"prepare", "send", "show"}},
		{"an answer for the last time it was open", func(p *PickerService, _ *pickerRig) { drawn(p); p.close(); p.open(); p.Drawn(ctx, 1) },
			[]string{"prepare", "send", "show", "hide", "empty the page", "prepare", "send"}},
		{"pastes into the app it opened over", func(p *PickerService, _ *pickerRig) {
			drawn(p)
			p.frontmost = func() frontApp { return mailApp }
			p.Paste(ctx, 1)
			p.Paste(ctx, 1) // Return again, on its way out
		}, []string{"prepare", "send", "show", "hide", "empty the page", "paste One. into Notes"}},
		{"one it does not have", func(p *PickerService, _ *pickerRig) { drawn(p); p.Paste(ctx, 9) }, []string{"prepare", "send", "show"}},
		{"copies and stays", func(p *PickerService, _ *pickerRig) { drawn(p); p.Copy(ctx, 1) }, []string{"prepare", "send", "show", "copy One."}},
		{"Escape", func(p *PickerService, _ *pickerRig) { drawn(p); p.Close(ctx) }, []string{"prepare", "send", "show", "hide", "empty the page"}},
		{"another window has no say", func(p *PickerService, r *pickerRig) {
			p.open()
			r.caller = "window-1"
			p.Ready(ctx)
			p.Drawn(ctx, 1)
			p.Paste(ctx, 1)
			p.Copy(ctx, 1)
			p.Close(ctx)
		}, []string{"prepare", "send"}},
		{"a new one while it is open", func(p *PickerService, _ *pickerRig) { drawn(p); p.recent.add(recentDictation{Text: "Two."}) }, []string{"prepare", "send", "show", "send"}},
		{"a new one while it is closed makes the page", func(p *PickerService, _ *pickerRig) { p.recent.add(recentDictation{Text: "Two."}) }, []string{"prepare"}},
		{"dictation is turned off", func(p *PickerService, _ *pickerRig) { drawn(p); p.recent.setOn(false) }, []string{"prepare", "send", "show", "hide", "empty the page"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			recent := &recentDictations{}
			recent.setOn(true)
			recent.add(recentDictation{Text: "One."})
			p, r := newPickerRig(recent)
			recent.onChange(p.changed)
			tt.do(p, r)
			if got := r.log.all(); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got  %q\nwant %q", got, tt.want)
			}
		})
	}
}

func TestPickerSends(t *testing.T) {
	recent := &recentDictations{}
	recent.setOn(true)
	at := time.UnixMilli(1_700_000_000_123)
	recent.add(recentDictation{Text: "</script>\u2028\"quoted\"\nnext", At: at, Length: 9500 * time.Millisecond, App: "Slack", Fate: fateCopied})
	p, r := newPickerRig(recent)
	p.open()
	want := &pickerData{Round: 1, Chord: "alt+shift+v", Items: []pickerItem{
		{ID: 1, Text: "</script>\u2028\"quoted\"\nnext", AtMs: 1_700_000_000_123, Seconds: 9.5, App: "Slack", Fate: fateCopied},
	}}
	if len(r.panel.sent) != 1 || !reflect.DeepEqual(r.panel.sent[0], want) {
		t.Errorf("sent %+v", r.panel.sent)
	}
	r.copy = errors.New("refused")
	if p.Copy(context.Background(), 1) {
		t.Error("said it copied")
	}
}

func TestPickerFrame(t *testing.T) {
	tests := []struct {
		name string
		s    panelScreen
		want panelRect
	}{
		// The panel's own top is a fifth of 880 pt down from 950, the window's a margin higher.
		{"a laptop", notchedScreen, panelRect{396, 334, 720, 480}},
		{"a screen left of and below the primary", panelScreen{Frame: panelRect{-1600, -900, 1600, 900}, Visible: panelRect{-1600, -900, 1600, 900}}, panelRect{-1160, -620, 720, 480}},
		{"a screen with little room: the panel stays on it", panelScreen{Frame: panelRect{0, 0, 800, 450}, Visible: panelRect{0, 0, 800, 450}}, panelRect{40, -40, 720, 480}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := pickerFrame(tt.s); got != tt.want {
				t.Errorf("frame %+v, want %+v", got, tt.want)
			}
		})
	}
}
