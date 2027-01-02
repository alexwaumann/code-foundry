//go:build mcp

package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework CoreGraphics -framework ScreenCaptureKit -framework CoreMedia -framework CoreImage -framework WebKit
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
extern void cfDriveViews(void *window, uintptr_t token);
extern void cfDriveEval(void *window, const char *identifier, const char *script, uintptr_t token);
extern void cfDriveInput(void *window, const char *json, uintptr_t token);
extern void cfDriveFocus(void *window, bool simulate, uintptr_t token);
extern void cfDriveStartBehind(void);
extern void cfDriveShot(void *window, const char *file, uintptr_t token);
extern void cfDriveFrames(void *window, const char *dir, double x, double y, double w, double h, double seconds, uintptr_t token);
extern void cfDriveQuit(uint32_t reason);
*/
import "C"

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"time"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// DriveService is what Wails's MCP server lacks for `make gui-drive`: real input, the pages,
// which are web views of their own, and a picture of the window. scripts/gui-drive.sh calls it
// with the server's call_bound_method. A build without the mcp tag has none of it.
type DriveService struct {
	window *application.WebviewWindow
}

// addDrive also has the window open behind the user's and driven with simulated focus from the
// start, so that the drive takes nothing from the app in front (drive_darwin.m, behind).
func addDrive(app *application.App, window *application.WebviewWindow, log *slog.Logger) {
	C.cfDriveStartBehind()
	s := &DriveService{window: window}
	app.RegisterService(application.NewService(s))
	var once sync.Once
	// A hook runs before the listeners of the same event, the one in main.go that shows the window.
	window.RegisterHook(events.Mac.WebViewDidFinishNavigation, func(*application.WindowEvent) {
		once.Do(func() {
			if err := s.ask(nil, func(w unsafe.Pointer, token C.uintptr_t) { C.cfDriveFocus(w, true, token) }); err != nil {
				log.Error("drive: simulated focus", "err", err)
				return
			}
			// Again once the window is in, which Focus also checks WebKit sees.
			go func() {
				for i := 0; i < 200 && !window.IsVisible(); i++ {
					time.Sleep(50 * time.Millisecond)
				}
				if err := s.Focus("simulated"); err != nil {
					log.Error("drive: simulated focus", "err", err)
				}
			}()
		})
	})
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
	// Focus is "simulated", as the drive starts, or "real" once asked for. Under simulated focus Key
	// says nothing about the user's screen.
	Focus string `json:"focus"`
	// Key: the window is the one the user's keyboard is in.
	Key      bool `json:"key"`
	Keyboard bool `json:"keyboard"`
	// Sheet: a native sheet is open and has the keyboard.
	Sheet bool        `json:"sheet"`
	Pages []DrivePage `json:"pages"`
	// Dialogs are the windows of pages' dialogs, over the whole app.
	Dialogs []DriveDialog `json:"dialogs"`
}

// DriveDialog is the window of a page's dialog (pagelib/dialog.tsx). Its document is the page's own,
// and it, not the page or the app under it, gets the input while it is on screen: but where a toast
// lies over it, which the app's document gets.
type DriveDialog struct {
	// ID is its page's and its key, "PAGE/KEY": `page` takes it.
	ID string  `json:"id"`
	X  float64 `json:"x"`
	Y  float64 `json:"y"`
	W  float64 `json:"w"`
	H  float64 `json:"h"`
	// Hidden: not drawn yet, or one of the app's dialogs is over it.
	Hidden   bool `json:"hidden"`
	Keyboard bool `json:"keyboard"`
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
	return s.askFor(driveTimeout, out, start)
}

// askFor is ask with a wait of its own, for a call that takes longer by design.
func (s *DriveService) askFor(wait time.Duration, out any, start func(window unsafe.Pointer, token C.uintptr_t)) error {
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
	case <-time.After(wait):
		driveRequests.Lock()
		delete(driveRequests.open, token)
		driveRequests.Unlock()
		return fmt.Errorf("no answer in %s: a page is busy, or a native menu or dialog is open", wait)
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

// driveView is a document that input may go to, "" for the app's, and where in it.
type driveView struct {
	id string
	at *DrivePoint
}

// deliver sends events and fails unless the documents count them (drive_arrive.go).
func (s *DriveService) deliver(events []driveEvent, in driveInput, views []driveView) error {
	before := make([]driveCounts, len(views))
	sure := len(views) > 0
	for i, view := range views {
		at, err := json.Marshal(view.at)
		if err != nil {
			return err
		}
		if err := s.eval(view.id, "const at = "+string(at)+";"+driveCount, &before[i]); err != nil {
			return err
		}
		sure = sure && before[i] != nil
	}
	if err := s.send(events); err != nil || !sure {
		return err
	}
	return in.await(before, func() []driveCounts {
		now := make([]driveCounts, len(views))
		for i, view := range views {
			// No answer is a page that the input closed or sent elsewhere: it arrived.
			_ = s.eval(view.id, driveCounted, &now[i])
		}
		return now
	}, time.Sleep)
}

// keyboardViews are the app's document and the page or page's dialog that has the keyboard, if one
// does: a key can move it from one to the other. None while a native sheet has it.
func (w DriveWindow) keyboardViews() []driveView {
	if w.Sheet {
		return nil
	}
	views := []driveView{{}}
	for _, p := range w.Pages {
		if p.Keyboard {
			views = append(views, driveView{id: p.ID})
		}
	}
	for _, d := range w.Dialogs {
		if d.Keyboard {
			views = append(views, driveView{id: d.ID})
		}
	}
	return views
}

// viewsAt are the app's document and the page or page's dialog under a point, which gets the input
// unless something of the app's is drawn there.
func (w DriveWindow) viewsAt(at DrivePoint) []driveView {
	views := []driveView{{at: &at}}
	for _, p := range w.Pages {
		if !p.Hidden && !p.Blocked && at.X >= p.X && at.X < p.X+p.W && at.Y >= p.Y && at.Y < p.Y+p.H {
			views = append(views, driveView{id: p.ID, at: &DrivePoint{X: at.X - p.X, Y: at.Y - p.Y}})
		}
	}
	for _, d := range w.Dialogs {
		if !d.Hidden && at.X >= d.X && at.X < d.X+d.W && at.Y >= d.Y && at.Y < d.Y+d.H {
			views = append(views, driveView{id: d.ID, at: &DrivePoint{X: at.X - d.X, Y: at.Y - d.Y}})
		}
	}
	return views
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
	for i := range w.Dialogs {
		d := &w.Dialogs[i]
		d.X, d.Y, d.W, d.H = d.X/w.Zoom, d.Y/w.Zoom, d.W/w.Zoom, d.H/w.Zoom
	}
	return w, nil
}

// near allows for the whole points that AppKit rounds a view's frame to.
func near(a, b float64) bool { return a-b < 1.5 && b-a < 1.5 }

// page finds a page by its ID, the start of it, or its name; "-" is the one on screen. A page's
// dialog goes by its whole ID, and "-" is it while it is on screen, for it has the input then.
func (w DriveWindow) page(which string) (DrivePage, error) {
	for _, d := range w.Dialogs {
		if d.ID == which || which == "-" && !d.Hidden {
			return DrivePage{ID: d.ID, X: d.X, Y: d.Y, W: d.W, H: d.H, Hidden: d.Hidden, Keyboard: d.Keyboard}, nil
		}
	}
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
// app's document, in the window as it is then.
func (s *DriveService) point(page, target string) (at DrivePoint, w DriveWindow, err error) {
	w, err = s.Window()
	if err != nil {
		return at, w, err
	}
	var p DrivePage
	if page != "" {
		if p, err = w.page(page); err != nil {
			return at, w, err
		}
		// A dialog that closes and a tab that just came up hold a page for a moment.
		for i := 0; p.Blocked && !p.Hidden && i < 40; i++ {
			time.Sleep(50 * time.Millisecond)
			if w, err = s.Window(); err != nil {
				return at, w, err
			}
			if p, err = w.page(p.ID); err != nil {
				return at, w, err
			}
		}
		if p.Hidden {
			return at, w, fmt.Errorf("the page %s is behind another tab", p.ID)
		}
		if p.Blocked {
			return at, w, fmt.Errorf("a menu or a dialog of the app is over the page %s and takes its input", p.ID)
		}
	}
	a, b, _ := strings.Cut(target, ",")
	x, errX := strconv.ParseFloat(strings.TrimSpace(a), 64)
	y, errY := strconv.ParseFloat(strings.TrimSpace(b), 64)
	if errX == nil && errY == nil {
		at = DrivePoint{X: x, Y: y}
		if page != "" && (x < 0 || y < 0 || x >= p.W || y >= p.H) {
			return at, w, fmt.Errorf("%s is outside the page, which is %.0f by %.0f", target, p.W, p.H)
		}
	} else if err = s.eval(p.ID, "const target = "+strconv.Quote(target)+";"+driveFind, &at); err != nil {
		return at, w, err
	}
	// A page has the window's zoom, so its pixels are as large as the app's.
	return DrivePoint{X: p.X + at.X, Y: p.Y + at.Y}, w, nil
}

// Mouse moves the pointer to a target and clicks there. how holds the words of the click:
// right, double, cmd, shift, alt, ctrl, or move for no click at all.
func (s *DriveService) Mouse(page, target string, how []string) (DrivePoint, error) {
	at, w, err := s.point(page, target)
	if err != nil {
		return at, err
	}
	event := driveEvent{Type: "move", X: at.X * w.Zoom, Y: at.Y * w.Zoom}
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
	if clicks == 0 {
		return at, s.send(events) // A pointer that is there already makes no event.
	}
	return at, s.deliver(events, driveInput{"pointerdown", "pointerup", clicks}, w.viewsAt(at))
}

// Wheel scrolls at a target by CSS pixels: down and to the right when positive.
func (s *DriveService) Wheel(page, target string, dx, dy float64) (DrivePoint, error) {
	at, w, err := s.point(page, target)
	if err != nil {
		return at, err
	}
	// In steps, as a wheel turns: one jump would skip what a page does on the way.
	const steps = 10
	var events []driveEvent
	for range steps {
		events = append(events, driveEvent{Type: "wheel", X: at.X * w.Zoom, Y: at.Y * w.Zoom, DX: dx * w.Zoom / steps, DY: dy * w.Zoom / steps})
	}
	return at, s.deliver(events, driveInput{"wheel", "wheel", 1}, w.viewsAt(at))
}

// Type types text where the keyboard is.
func (s *DriveService) Type(text string) error {
	w, err := s.Window()
	if err != nil {
		return err
	}
	events := driveText(text)
	return s.deliver(events, driveInput{"keydown", "keyup", len(events) / 2}, w.keyboardViews())
}

// Press presses chords one after another where the keyboard is.
func (s *DriveService) Press(chords []string) error {
	for _, chord := range chords {
		events, err := driveChord(chord)
		if err != nil {
			return err
		}
		w, err := s.Window()
		if err != nil {
			return err
		}
		if err := s.deliver(events, driveChordInput(events), w.keyboardViews()); err != nil {
			return fmt.Errorf("%s: %w", chord, err)
		}
	}
	return nil
}

// Focus is how the window is driven. "simulated", as it starts, has it say that it is the key
// window, behind the user's windows or a locked screen. "real" lets it come to the front and take
// the keyboard from the app there, and is only for what simulated focus cannot show: activation,
// native menus, the keyboard between apps.
func (s *DriveService) Focus(mode string) error {
	if mode != "simulated" && mode != "real" {
		return fmt.Errorf("%q is not simulated or real", mode)
	}
	if err := s.ask(nil, func(window unsafe.Pointer, token C.uintptr_t) {
		C.cfDriveFocus(window, C.bool(mode == "simulated"), token)
	}); err != nil || mode == "real" {
		return err
	}
	var state string
	if err := s.eval("", `for (let i = 0; i < 40 && document.hidden; i++) await new Promise((r) => setTimeout(r, 50));
		return document.visibilityState;`, &state); err != nil {
		return err
	}
	if state != "visible" {
		return errors.New("WebKit does not take the window for a visible one: nothing seen in it can be trusted")
	}
	return nil
}

// Quit sends the app, by its own pid, the quit Apple event that macOS sends: with reason, a four
// letter code (kAEQuitReason: rlgo a log out, rest a restart, shut a shutdown, quia a quit of
// every app), as at the end of a session; with "", none, as the Dock's Quit. The app sends it to
// itself, so macOS asks nobody, and this Mac is not logged out.
func (s *DriveService) Quit(reason string) error {
	var code uint32
	if reason != "" {
		if len(reason) != 4 {
			return fmt.Errorf("%q is not a four letter code", reason)
		}
		code = uint32(reason[0])<<24 | uint32(reason[1])<<16 | uint32(reason[2])<<8 | uint32(reason[3])
	}
	C.cfDriveQuit(C.uint32_t(code))
	return nil
}

// Frames records the window's region (x, y, w, h: points from its content's top left) for seconds, as
// the window server puts its views together, one PNG to a frame in dir (an absolute path), and says
// how many came and when, in ms from the first. Under simulated focus too: behind the user's windows.
func (s *DriveService) Frames(dir string, x, y, w, h, seconds float64) (map[string]any, error) {
	if seconds <= 0 || seconds > 10 {
		return nil, fmt.Errorf("seconds %v: from more than 0 to 10", seconds)
	}
	var out map[string]any
	// The run, and then its PNGs written.
	err := s.askFor(time.Duration(seconds*float64(time.Second))+30*time.Second, &out, func(window unsafe.Pointer, token C.uintptr_t) {
		d := C.CString(dir)
		defer C.free(unsafe.Pointer(d))
		C.cfDriveFrames(window, d, C.double(x), C.double(y), C.double(w), C.double(h), C.double(seconds), token)
	})
	return out, err
}

// Shot writes a PNG of the window to an absolute path.
func (s *DriveService) Shot(path string) error {
	return s.ask(nil, func(window unsafe.Pointer, token C.uintptr_t) {
		file := C.CString(path)
		defer C.free(unsafe.Pointer(file))
		C.cfDriveShot(window, file, token)
	})
}
