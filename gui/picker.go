package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"math"
	"sync"
	"time"
)

// The picker of recent dictations (docs/notes/dictation-recent.md): a panel above the app in
// front, which stays in front, so the paste goes back to where the user was. The host has the
// words and sends them to this one page by running a function of it: an event would reach every
// window, and Wails logs what a bound method returns.

const (
	// pickerName is the window's name, which PickerService knows its page by.
	pickerName = "dictation-picker"
	// pickerWidth and pickerHeight are the panel, pickerMargin the clear edge its shadow falls on
	// (src/picker/Picker.tsx has the same).
	pickerWidth, pickerHeight = 640.0, 400.0
	pickerMargin              = 40.0
	// pickerTop is where the panel starts, as a share of the screen's height from its top.
	pickerTop = 0.2
	// pickerWait is how long the page has to draw the list. The first time it also has to load.
	pickerWait = 5 * time.Second
)

// pickerFrame is the window's frame on a screen: centred, and a fifth of the way down, or as far
// up as a small screen needs.
func pickerFrame(s panelScreen) panelRect {
	w, h := pickerWidth+2*pickerMargin, pickerHeight+2*pickerMargin
	top := s.Visible.top() - s.Visible.Height*pickerTop + pickerMargin
	return panelRect{
		X:      math.Round(s.Visible.X + (s.Visible.Width-w)/2),
		Y:      math.Round(math.Max(top-h, s.Visible.Y-pickerMargin)),
		Width:  w,
		Height: h,
	}
}

// pickerPanel is the window (panelWindow; a fake in tests).
type pickerPanel interface {
	prepare()
	show() bool
	hide()
	exec(js string)
}

// pickerItem is one dictation as the page reads it (src/api/picker.ts).
type pickerItem struct {
	ID      uint64     `json:"id"`
	Text    string     `json:"text"`
	AtMs    int64      `json:"atMs"`
	Seconds float64    `json:"seconds"`
	App     string     `json:"app"`
	Fate    recentFate `json:"fate"`
}

// pickerData is what the page is sent. Round is new each time the picker opens: the page starts
// over then, and otherwise keeps the search and the selection.
type pickerData struct {
	Round uint64       `json:"round"`
	Chord string       `json:"chord"`
	Items []pickerItem `json:"items"`
}

type pickerState int

const (
	pickerClosed  pickerState = iota
	pickerDrawing             // the page has been sent the list, and shows once it has drawn it
	pickerShown
)

// PickerService is bound to the picker's page, and answers no other window.
type PickerService struct {
	log    *slog.Logger
	recent *recentDictations
	// The rest is set by main before the app runs.
	panel     pickerPanel
	frontmost func() frontApp
	paste     func(text string, into frontApp)
	copyText  func(string) error
	chord     func() string
	// caller is the name of the window a bound call came from.
	caller func(context.Context) string
	after  func(d time.Duration, f func())

	mu    sync.Mutex
	state pickerState
	round uint64
	// into is the app that was in front when it opened.
	into frontApp
}

// NewPickerService returns the service; main sets the rest.
func NewPickerService(recent *recentDictations, log *slog.Logger) *PickerService {
	return &PickerService{log: log, recent: recent, after: func(d time.Duration, f func()) { time.AfterFunc(d, f) }}
}

// open shows the picker, unless it is open.
func (p *PickerService) open() {
	into := p.frontmost()
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.state != pickerClosed {
		return
	}
	p.state, p.into = pickerDrawing, into
	p.round++
	round := p.round
	p.panel.prepare()
	p.sendLocked()
	p.after(pickerWait, func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.state == pickerDrawing && p.round == round {
			p.log.Warn("dictation: the picker's page did not draw; not showing it")
			p.closeLocked()
		}
	})
}

// close hides the picker, and says whether it was open.
func (p *PickerService) close() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.closeLocked()
}

func (p *PickerService) closeLocked() bool {
	if p.state == pickerClosed {
		return false
	}
	p.state = pickerClosed
	p.panel.hide()
	// The page keeps no words while it is hidden.
	p.panel.exec("window.cfPicker?.(null)")
	return true
}

// changed follows the list. The first dictation makes the page, so it has loaded by the time it is
// wanted.
func (p *PickerService) changed() {
	empty := len(p.recent.all()) == 0
	p.mu.Lock()
	defer p.mu.Unlock()
	switch {
	case p.state == pickerClosed:
		if !empty {
			p.panel.prepare()
		}
	case empty: // dictation was turned off
		p.closeLocked()
	default:
		p.sendLocked()
	}
}

func (p *PickerService) sendLocked() {
	list := p.recent.all()
	data := pickerData{Round: p.round, Chord: p.chord(), Items: make([]pickerItem, len(list))}
	for i, d := range list {
		data.Items[i] = pickerItem{ID: d.ID, Text: d.Text, AtMs: d.At.UnixMilli(), Seconds: d.Length.Seconds(), App: d.App, Fate: d.Fate}
	}
	js, err := json.Marshal(data) // escapes what a script may not carry as it is
	if err != nil {
		p.log.Error("dictation: the picker's list", "err", err)
		return
	}
	p.panel.exec("window.cfPicker?.(" + string(js) + ")")
}

// Ready is the page, just loaded: what it was sent before that went nowhere.
func (p *PickerService) Ready(ctx context.Context) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.caller(ctx) == pickerName && p.state != pickerClosed {
		p.sendLocked()
	}
}

// Drawn is the page having drawn the list it was sent for round: now it can be seen.
func (p *PickerService) Drawn(ctx context.Context, round uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.caller(ctx) == pickerName && p.state == pickerDrawing && p.round == round {
		p.state = pickerShown
		p.panel.show()
	}
}

// Paste closes the picker and pastes dictation id into the app the user was in.
func (p *PickerService) Paste(ctx context.Context, id uint64) {
	d, ok := p.recent.get(id)
	if !ok || p.caller(ctx) != pickerName {
		return
	}
	p.mu.Lock()
	into, open := p.into, p.closeLocked()
	p.mu.Unlock()
	if open {
		p.paste(d.Text, into)
	}
}

// Copy leaves dictation id on the clipboard, and says whether it did.
func (p *PickerService) Copy(ctx context.Context, id uint64) bool {
	d, ok := p.recent.get(id)
	if !ok || p.caller(ctx) != pickerName {
		return false
	}
	if err := p.copyText(d.Text); err != nil {
		p.log.Warn("dictation: copy from the picker", "err", err)
		return false
	}
	return true
}

// Close is Escape, or a click beside the panel.
func (p *PickerService) Close(ctx context.Context) {
	if p.caller(ctx) == pickerName {
		p.close()
	}
}
