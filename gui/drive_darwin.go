//go:build mcp

package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework CoreGraphics -framework ScreenCaptureKit -framework WebKit
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
extern void cfDriveViews(void *window, uintptr_t token);
extern void cfDriveEval(void *window, const char *identifier, const char *script, uintptr_t token);
extern void cfDriveInput(void *window, const char *json, uintptr_t token);
extern void cfDriveFocus(void *window, bool simulate, uintptr_t token);
extern void cfDriveShot(void *window, const char *file, uintptr_t token);
*/
import "C"

import (
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// DriveService is what Wails's MCP server lacks for `make gui-drive`: real input, the pages,
// which are web views of their own, and a picture of the window. scripts/gui-drive.sh calls it
// with the server's call_bound_method. A build without the mcp tag has none of it.
type DriveService struct {
	window *application.WebviewWindow
}

func addDrive(app *application.App, window *application.WebviewWindow) {
	app.RegisterService(application.NewService(&DriveService{window: window}))
}

// DrivePage is a page in the window. Its box is in CSS pixels of the app's document.
type DrivePage struct {
	ID string `json:"id"`
	// Name is the page's name in the app, "" while it is behind another tab.
	Name string  `json:"name"`
	URL  string  `json:"url"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	W    float64 `json:"w"`
	H    float64 `json:"h"`
	// Zoom is the page's own.
	Zoom   float64 `json:"zoom"`
	Hidden bool    `json:"hidden"`
	// Blocked: a menu or a dialog of the app is over it, and the page gets no input.
	Blocked  bool `json:"blocked"`
	Keyboard bool `json:"keyboard"`
}

// DriveWindow is the window and who has its keyboard.
type DriveWindow struct {
	Zoom float64 `json:"zoom"`
	// Focus is "real", or "simulated" after Focus: then Key says nothing about the user's screen.
	Focus string `json:"focus"`
	// Key: the window is the one the user's keyboard is in.
	Key      bool        `json:"key"`
	Keyboard bool        `json:"keyboard"`
	Pages    []DrivePage `json:"pages"`
}

const driveTimeout = 10 * time.Second

type driveResult struct {
	json []byte
	err  error
}

var driveRequests = struct {
	sync.Mutex
	next uintptr
	open map[uintptr]chan driveResult
}{open: map[uintptr]chan driveResult{}}

// driveDone is cfDriveDone in Go. A request nobody waits for any more is gone from the map.
func driveDone(token uintptr, result []byte, why string) {
	driveRequests.Lock()
	ch := driveRequests.open[token]
	delete(driveRequests.open, token)
	driveRequests.Unlock()
	if ch == nil {
		return
	}
	if why != "" {
		ch <- driveResult{err: errors.New(why)}
		return
	}
	ch <- driveResult{json: result}
}

// ask runs start on the main thread and waits for its driveDone.
func (s *DriveService) ask(out any, start func(window unsafe.Pointer, token C.uintptr_t)) error {
	ch := make(chan driveResult, 1)
	driveRequests.Lock()
	driveRequests.next++
	token := driveRequests.next
	driveRequests.open[token] = ch
	driveRequests.Unlock()
	application.InvokeAsync(func() { start(s.window.NativeWindow(), C.uintptr_t(token)) })
	select {
	case r := <-ch:
		if r.err != nil || out == nil {
			return r.err
		}
		return json.Unmarshal(r.json, out)
	case <-time.After(driveTimeout):
		driveRequests.Lock()
		delete(driveRequests.open, token)
		driveRequests.Unlock()
		return fmt.Errorf("no answer in %s: a page is busy, or a native menu or dialog is open", driveTimeout)
	}
}

// eval runs a function body in a page, or in the app's document for "", and decodes what it returns.
func (s *DriveService) eval(page, body string, out any) error {
	var text string
	js := "const value = await (async () => {\n" + body + "\n})(); return JSON.stringify(value === undefined ? null : value) ?? 'null'"
	err := s.ask(&text, func(window unsafe.Pointer, token C.uintptr_t) {
		id, script := C.CString(page), C.CString(js)
		defer C.free(unsafe.Pointer(id))
		defer C.free(unsafe.Pointer(script))
		C.cfDriveEval(window, id, script, token)
	})
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(text), out)
}

func (s *DriveService) send(events []driveEvent) error {
	data, err := json.Marshal(events)
	if err != nil {
		return err
	}
	return s.ask(nil, func(window unsafe.Pointer, token C.uintptr_t) {
		text := C.CString(string(data))
		defer C.free(unsafe.Pointer(text))
		C.cfDriveInput(window, text, token)
	})
}

// Window lists the pages, those behind another tab too.
func (s *DriveService) Window() (DriveWindow, error) {
	var w DriveWindow
	if err := s.ask(&w, func(window unsafe.Pointer, token C.uintptr_t) { C.cfDriveViews(window, token) }); err != nil {
		return w, err
	}
	var slots []struct {
		Name string
		X, Y float64
	}
	if err := s.eval("", `return [...document.querySelectorAll("[data-native-page]")].map((el) => {
		const { x, y } = el.getBoundingClientRect();
		return { Name: el.getAttribute("aria-label") ?? "", X: x, Y: y };
	})`, &slots); err != nil {
		return w, err
	}
	for i := range w.Pages {
		p := &w.Pages[i]
		p.X, p.Y, p.W, p.H = p.X/w.Zoom, p.Y/w.Zoom, p.W/w.Zoom, p.H/w.Zoom
		for _, slot := range slots {
			if !p.Hidden && near(slot.X, p.X) && near(slot.Y, p.Y) {
				p.Name = slot.Name
			}
		}
	}
	return w, nil
}

// near allows for the whole points that AppKit rounds a view's frame to.
func near(a, b float64) bool { return a-b < 1.5 && b-a < 1.5 }

// page finds a page by its ID, the start of it, or its name; "-" is the one on screen.
func (w DriveWindow) page(which string) (DrivePage, error) {
	var found []DrivePage
	for _, p := range w.Pages {
		switch {
		case p.ID == which:
			return p, nil
		case which == "-" && !p.Hidden, p.Name == which, len(which) >= 4 && strings.HasPrefix(p.ID, which):
			found = append(found, p)
		}
	}
	if len(found) != 1 {
		return DrivePage{}, fmt.Errorf("%d pages are %q: take an id from `pages`", len(found), which)
	}
	return found[0], nil
}

// Eval runs a function body in a page and gives what it returns.
func (s *DriveService) Eval(page, js string) (any, error) {
	id := ""
	if page != "" {
		w, err := s.Window()
		if err != nil {
			return nil, err
		}
		p, err := w.page(page)
		if err != nil {
			return nil, err
		}
		id = p.ID
	}
	var out any
	err := s.eval(id, js, &out)
	return out, err
}

// DrivePoint is where the input went, in CSS pixels of the app's document.
type DrivePoint struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// driveFind gives the middle of an element, scrolled into view, unless something covers it.
const driveFind = `
	const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
	const text = target.startsWith("text=") ? target.slice(5) : null;
	const el = text === null ? [...document.querySelectorAll(target)].find(shown)
		: [...document.querySelectorAll("body *")].filter((e) => shown(e) && e.innerText?.trim() === text).at(-1);
	if (!el) throw new Error("nothing on screen is " + target);
	// A dialog's button is off for a moment, so that a click meant for what was there does not press it.
	for (let i = 0; i < 40 && el.matches(":disabled"); i++) await new Promise((r) => setTimeout(r, 50));
	if (el.matches(":disabled")) throw new Error(target + " is disabled");
	el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
	await new Promise((r) => setTimeout(r, 50));
	const r = el.getBoundingClientRect();
	const x = r.x + r.width / 2, y = r.y + r.height / 2;
	const top = document.elementFromPoint(x, y);
	if (!top || !(el.contains(top) || top.contains(el))) throw new Error(target + " is covered by " + (top?.outerHTML.slice(0, 120) ?? "nothing: it is out of view"));
	return { x, y };`

// point resolves a target, "120,80" or a selector or "text=Save", in a page or for "" in the
// app's document.
func (s *DriveService) point(page, target string) (at DrivePoint, zoom float64, err error) {
	w, err := s.Window()
	if err != nil {
		return at, 0, err
	}
	var p DrivePage
	if page != "" {
		if p, err = w.page(page); err != nil {
			return at, 0, err
		}
		if p.Hidden {
			return at, 0, fmt.Errorf("the page %s is behind another tab", p.ID)
		}
		if p.Blocked {
			return at, 0, fmt.Errorf("a menu or a dialog of the app is over the page %s and takes its input", p.ID)
		}
	}
	a, b, _ := strings.Cut(target, ",")
	x, errX := strconv.ParseFloat(strings.TrimSpace(a), 64)
	y, errY := strconv.ParseFloat(strings.TrimSpace(b), 64)
	if errX == nil && errY == nil {
		at = DrivePoint{X: x, Y: y}
	} else if err = s.eval(p.ID, "const target = "+strconv.Quote(target)+";"+driveFind, &at); err != nil {
		return at, 0, err
	}
	// A page has the window's zoom, so its pixels are as large as the app's.
	return DrivePoint{X: p.X + at.X, Y: p.Y + at.Y}, w.Zoom, nil
}

// Mouse moves the pointer to a target and clicks there. how holds the words of the click:
// right, double, cmd, shift, alt, ctrl, or move for no click at all.
func (s *DriveService) Mouse(page, target string, how []string) (DrivePoint, error) {
	at, zoom, err := s.point(page, target)
	if err != nil {
		return at, err
	}
	event := driveEvent{Type: "move", X: at.X * zoom, Y: at.Y * zoom}
	down, up, clicks := "down", "up", 1
	for _, word := range how {
		m, modifier := driveModifiers[word]
		switch {
		case modifier:
			event.Flags |= m.flag
		case word == "right":
			down, up = "rightDown", "rightUp"
		case word == "double":
			clicks = 2
		case word == "move":
			clicks = 0
		default:
			return at, fmt.Errorf("%q is not right, double, move, cmd, shift, alt or ctrl", word)
		}
	}
	events := []driveEvent{event}
	for n := 1; n <= clicks; n++ {
		for _, kind := range []string{down, up} {
			next := event
			next.Type, next.Clicks = kind, n
			events = append(events, next)
		}
	}
	return at, s.send(events)
}

// Wheel scrolls at a target by CSS pixels: down and to the right when positive.
func (s *DriveService) Wheel(page, target string, dx, dy float64) (DrivePoint, error) {
	at, zoom, err := s.point(page, target)
	if err != nil {
		return at, err
	}
	// In steps, as a wheel turns: one jump would skip what a page does on the way.
	const steps = 10
	var events []driveEvent
	for range steps {
		events = append(events, driveEvent{Type: "wheel", X: at.X * zoom, Y: at.Y * zoom, DX: dx * zoom / steps, DY: dy * zoom / steps})
	}
	return at, s.send(events)
}

// Type types text where the keyboard is.
func (s *DriveService) Type(text string) error { return s.send(driveText(text)) }

// Press presses chords one after another where the keyboard is.
func (s *DriveService) Press(chords []string) error {
	for _, chord := range chords {
		events, err := driveChord(chord)
		if err != nil {
			return err
		}
		if err := s.send(events); err != nil {
			return err
		}
	}
	return nil
}

// Focus lets the window be driven behind a locked screen: "simulated" has it say that it is the
// key window, and "real" is how it starts. What is checked under simulated focus says nothing
// about activation, native menus or what another app in front does.
func (s *DriveService) Focus(mode string) error {
	if mode != "simulated" && mode != "real" {
		return fmt.Errorf("%q is not simulated or real", mode)
	}
	return s.ask(nil, func(window unsafe.Pointer, token C.uintptr_t) {
		C.cfDriveFocus(window, C.bool(mode == "simulated"), token)
	})
}

// Shot writes a PNG of the window to an absolute path.
func (s *DriveService) Shot(path string) error {
	return s.ask(nil, func(window unsafe.Pointer, token C.uintptr_t) {
		file := C.CString(path)
		defer C.free(unsafe.Pointer(file))
		C.cfDriveShot(window, file, token)
	})
}
