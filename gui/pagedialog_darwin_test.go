package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

// A plugin page's dialog is a view of its own over the whole window (pageview_darwin.m's
// CFDialogView), whose document the page writes from its own script (pagelib/dialog.tsx). These
// run the window's real page views in a window that is never on screen (dialogHarness), with keys
// pressed through NSApp as a user's are: what the window does with Tab, Escape and the app's chords
// in the dialog, and where the keyboard goes as the dialog goes.

const harnessPageID = "0123456789abcdef0123456789abcdef"

// The page: on openDialog it opens its dialog's window and writes it, as pagelib/dialog.tsx does,
// with what of that document the window relies on: cf:dialog-wrap, and the keyboard back where it
// was as the window comes back on top.
const harnessPage = `<!doctype html><html><body><input id=pagefield><script>
window.keys = [];
window.wraps = [];
window.openDialog = () => {
  const w = window.open("about:blank", "_blank");
  if (!w) return "refused";
  const d = w.document;
  d.open();
  d.write('<!doctype html><html><body><input id=a><button id=b1>One</button><button id=b2>Two</button><input id=z><button id=close>Close</button></body></html>');
  d.close();
  d.addEventListener("cf:dialog-wrap", (e) => {
    wraps.push(e.detail);
    const list = Array.from(d.querySelectorAll(e.detail.keyboardNavigation ? "input, button" : "input"));
    (e.detail.backward ? list.at(-1) : list[0]).focus();
  });
  d.addEventListener("keydown", (e) => {
    keys.push((e.metaKey ? "cmd+" : "") + e.key);
    // As a page may: take the key itself, so that WebKit does not give it back to the app.
    if (window.prevent) e.preventDefault();
  });
  window.pointers = [];
  d.addEventListener("pointerdown", (e) => { pointers.push("down"); });
  d.addEventListener("pointermove", (e) => { pointers.push("move"); });
  let last = null;
  d.addEventListener("focusin", (e) => { if (e.target !== d.body) last = e.target; });
  w.addEventListener("focus", () => { if ((!d.activeElement || d.activeElement === d.body) && last) last.focus(); });
  d.getElementById("a").focus();
  window.dialogWindow = w;
  return "ok";
};
</script></body></html>`

func shellPost(h *dialogHarness, packet map[string]any) error {
	b, err := json.Marshal(packet)
	if err != nil {
		return fmt.Errorf("packet: %w", err)
	}
	if got := h.eval("shell", "post("+string(b)+")"); got != "true" {
		return fmt.Errorf("the shell did not post %s: %s", packet["type"], got)
	}
	return nil
}

// waitFor evaluates js in view until it gives want, for five seconds at most.
func waitFor(h *dialogHarness, view, js, want string) error {
	var got string
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
		if got = h.eval(view, js); got == want {
			return nil
		}
		h.turn(0.05)
	}
	return fmt.Errorf("%s in %s is %s, want %s", js, view, got, want)
}

// shellHeard is what the router told the shell since the last call, as packets.
func shellHeard(h *dialogHarness) []map[string]any {
	var out []map[string]any
	_ = json.Unmarshal([]byte(h.eval("shell", "said.splice(0)")), &out)
	return out
}

func saidType(packets []map[string]any, kind string) []map[string]any {
	var out []map[string]any
	for _, p := range packets {
		if p["type"] == kind {
			out = append(out, p)
		}
	}
	return out
}

// openHarnessDialog mounts the page on screen, opens its dialog as the app does (the shell expects
// it, the page opens it, the shell's layer blocks the page and lays the dialog out on top) and
// returns once the dialog has the keyboard.
func openHarnessDialog() (*dialogHarness, error) {
	h, ok := openDialogHarness()
	if !ok {
		return nil, fmt.Errorf("no harness window")
	}
	steps := []func() error{
		func() error {
			return shellPost(h, map[string]any{"type": "mount", "id": harnessPageID, "srcDoc": harnessPage, "dialogs": true,
				"name": "Test page", "scheme": "dark", "background": "#202020", "packageSession": "s1"})
		},
		func() error { return waitFor(h, "page", "typeof window.openDialog", `"function"`) },
		func() error {
			h.quiet()
			return shellPost(h, map[string]any{"type": "layout", "id": harnessPageID, "x": 0, "y": 52, "w": 900, "h": 648, "blocked": false})
		},
		func() error {
			return shellPost(h, map[string]any{"type": "dialog-expect", "id": harnessPageID, "key": "k1"})
		},
		func() error { return waitFor(h, "page", "openDialog()", `"ok"`) },
		func() error {
			h.quiet()
			if err := shellPost(h, map[string]any{"type": "layout", "id": harnessPageID, "x": 0, "y": 52, "w": 900, "h": 648, "blocked": true}); err != nil {
				return err
			}
			return shellPost(h, map[string]any{"type": "dialog-layout", "id": harnessPageID, "key": "k1", "x": 0, "y": 0, "w": 900, "h": 700, "shown": true, "top": true})
		},
		func() error {
			for i := 0; i < 50 && h.responder() != "dialog"; i++ {
				h.turn(0.05)
			}
			if r := h.responder(); r != "dialog" {
				return fmt.Errorf("the keyboard is with the %s, want the dialog", r)
			}
			return waitFor(h, "dialog", "document.activeElement.id", `"a"`)
		},
	}
	for _, step := range steps {
		if err := step(); err != nil {
			h.close()
			return nil, err
		}
	}
	shellHeard(h)
	return h, nil
}

// truthy: the window boxes a press's flags as numbers, which the shell reads as booleans.
func truthy(v any) bool { return v == true || v == float64(1) }

func activeID(h *dialogHarness) string {
	return strings.Trim(h.eval("dialog", "document.activeElement.id || document.activeElement.tagName"), `"`)
}

// Tab moves the keyboard as the Mac's Keyboard navigation setting says (all controls, or text fields
// only), and where it would leave the dialog's document the window keeps it and the document comes
// round to its other end (takeFocus, cf:dialog-wrap). Shift-Tab the same, backward.
func TestPageDialogTabStaysInTheDialog(t *testing.T) {
	for _, tc := range []struct{ name, mode string }{
		{"keyboard navigation on", "2"},
		{"keyboard navigation off", "0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			runOnMainThreadWith(t, "page-dialog-tab-"+tc.mode, "-AppleKeyboardUIMode", tc.mode)
		})
	}
}

func init() {
	for mode, want := range map[string]struct{ walk, back, wrap string }{
		"2": {"a b1 b2 z close a b1 b2 z close a", "close", `[{"backward":true,"keyboardNavigation":true}]`},
		"0": {"a z a z a z a z a z a", "z", `[{"backward":true,"keyboardNavigation":false}]`},
	} {
		onMainThread["page-dialog-tab-"+mode] = func() error {
			h, err := openHarnessDialog()
			if err != nil {
				return err
			}
			defer h.close()
			got := []string{activeID(h)}
			for range 10 {
				h.key("\t", keyTab, 0)
				got = append(got, activeID(h))
				if r := h.responder(); r != "dialog" {
					return fmt.Errorf("Tab after %s: the keyboard is with the %s, want the dialog", strings.Join(got, " "), r)
				}
			}
			if strings.Join(got, " ") != want.walk {
				return fmt.Errorf("Tab went %s, want %s", strings.Join(got, " "), want.walk)
			}
			h.eval("page", "wraps.splice(0).length")
			h.eval("dialog", `document.getElementById("a").focus(), 0`)
			h.key("\x19", keyTab, flagShift)
			if r := h.responder(); r != "dialog" {
				return fmt.Errorf("Shift-Tab from the first field: the keyboard is with the %s, want the dialog", r)
			}
			// The window says which controls Tab reaches, so that the document comes round to the last of
			// those: with Keyboard navigation off a field, never the button Tab does not reach.
			if w := h.eval("page", "wraps"); w != want.wrap {
				return fmt.Errorf("Shift-Tab from the first field: the document heard %s, want %s", w, want.wrap)
			}
			if a := activeID(h); a != want.back {
				return fmt.Errorf("Shift-Tab from the first field went to %s, want %s", a, want.back)
			}
			return nil
		}
	}
}

// Escape in the dialog is the document's, which may hang: the window tells the shell too, which asks
// the page to answer (pageDialogHost.ts). Not with ⌘ held, which is a chord of the app's.
func TestPageDialogEscapeReachesTheShell(t *testing.T) { runOnMainThread(t, "page-dialog-escape") }

// The app's chords reach the app from a page's own document only: from a dialog the window tells the
// shell of them. What is typed without ⌘ or ⌃ is the page's alone.
func TestPageDialogChordsReachTheShell(t *testing.T) { runOnMainThread(t, "page-dialog-chord") }

// The keyboard's way back: to the shell while one of the app's dialogs is over the page's, and to
// the field it had as the page's comes back on top; to the page as its dialog closes, or to the
// shell when the page's tab went behind another meanwhile.
func TestPageDialogKeyboardGoesBack(t *testing.T) { runOnMainThread(t, "page-dialog-return") }

func init() {
	onMainThread["page-dialog-escape"] = func() error {
		h, err := openHarnessDialog()
		if err != nil {
			return err
		}
		defer h.close()
		// One press is one probe, whatever the document does with it: the way out of a dialog that
		// keeps refusing counts presses (pageDialogHost.ts).
		for _, tc := range []struct{ name, setup string }{
			{"a field has the keyboard", `document.getElementById("a").focus()`},
			{"the document takes Escape", `(opener.prevent = true, document.getElementById("a").focus())`},
			{"no field has the keyboard", `(opener.prevent = false, document.activeElement.blur())`},
		} {
			h.eval("dialog", tc.setup)
			h.eval("page", "keys.splice(0)")
			h.key("\x1b", keyEscape, 0)
			if esc := saidType(shellHeard(h), "dialog-escape"); len(esc) != 1 || esc[0]["key"] != "k1" {
				return fmt.Errorf("%s, Escape: the shell heard %v, want one dialog-escape for k1", tc.name, esc)
			}
			if k := h.eval("page", "keys.splice(0)"); k != `["Escape"]` {
				return fmt.Errorf("%s, Escape: the document heard %s, want Escape", tc.name, k)
			}
		}
		// The way out comes at the third: three presses as quick as can be are three.
		h.keys("\x1b", keyEscape, 0, 3)
		if esc := saidType(shellHeard(h), "dialog-escape"); len(esc) != 3 {
			return fmt.Errorf("three quick Escapes: the shell heard %v, want three dialog-escape", esc)
		}
		// A held key is one press, however long it repeats.
		h.hold("\x1b", keyEscape, 3)
		if esc := saidType(shellHeard(h), "dialog-escape"); len(esc) != 1 {
			return fmt.Errorf("Escape held: the shell heard %v, want one dialog-escape", esc)
		}
		h.key("\x1b", keyEscape, flagCommand)
		if esc := saidType(shellHeard(h), "dialog-escape"); len(esc) != 0 {
			return fmt.Errorf("⌘Escape: the shell heard %v, want no dialog-escape", esc)
		}
		return nil
	}
	onMainThread["page-dialog-chord"] = func() error {
		h, err := openHarnessDialog()
		if err != nil {
			return err
		}
		defer h.close()
		// WebKit gives a ⌘ key that the document left alone back to the app (pageview_darwin.m's
		// watchInput): it is one press all the same, and so is one the document took.
		for _, prevent := range []bool{false, true} {
			h.eval("page", fmt.Sprintf("window.prevent = %t", prevent))
			h.key("k", keyK, flagCommand)
			chords := saidType(shellHeard(h), "dialog-chord")
			if len(chords) != 1 {
				return fmt.Errorf("⌘K, the document taking it %t: the shell heard %v, want one dialog-chord", prevent, chords)
			}
			press, _ := chords[0]["press"].(map[string]any)
			if chords[0]["key"] != "k1" || press["key"] != "k" || !truthy(press["metaKey"]) || truthy(press["shiftKey"]) {
				return fmt.Errorf("⌘K: the shell heard %v", chords[0])
			}
		}
		// The shell's document hears none of them itself: the chord comes to it as the packet alone.
		if k := h.eval("shell", "shellKeys.splice(0)"); k != "[]" {
			return fmt.Errorf("⌘K: the shell's document heard %s, want nothing", k)
		}
		h.eval("page", "window.prevent = false")
		h.keys("k", keyK, flagCommand, 2)
		if chords := saidType(shellHeard(h), "dialog-chord"); len(chords) != 2 {
			return fmt.Errorf("⌘K twice quickly: the shell heard %v, want two dialog-chord", chords)
		}
		h.key("k", keyK, 0)
		if chords := saidType(shellHeard(h), "dialog-chord"); len(chords) != 0 {
			return fmt.Errorf("k: the shell heard %v, want nothing", chords)
		}
		if v := h.eval("dialog", `document.getElementById("a").value`); v != `"k"` {
			return fmt.Errorf("k: the field has %s, want k", v)
		}
		return nil
	}
	onMainThread["page-dialog-return"] = func() error {
		h, err := openHarnessDialog()
		if err != nil {
			return err
		}
		defer h.close()
		h.eval("dialog", `document.getElementById("z").focus(), 0`)
		layout := func(top bool) error {
			return shellPost(h, map[string]any{"type": "dialog-layout", "id": harnessPageID, "key": "k1", "x": 0, "y": 0, "w": 900, "h": 700, "shown": true, "top": top})
		}
		if err := layout(false); err != nil {
			return err
		}
		h.turn(0.1)
		if r := h.responder(); r != "shell" {
			return fmt.Errorf("an app's dialog over it: the keyboard is with the %s, want the shell", r)
		}
		if err := layout(true); err != nil {
			return err
		}
		h.turn(0.1)
		if r := h.responder(); r != "dialog" {
			return fmt.Errorf("on top again: the keyboard is with the %s, want the dialog", r)
		}
		if err := waitFor(h, "dialog", "document.activeElement.id", `"z"`); err != nil {
			return fmt.Errorf("on top again: %w", err)
		}
		if err := shellPost(h, map[string]any{"type": "dialog-close", "id": harnessPageID, "key": "k1"}); err != nil {
			return err
		}
		h.turn(0.1)
		if r := h.responder(); r != "page" {
			return fmt.Errorf("closed: the keyboard is with the %s, want the page", r)
		}
		return nil
	}
	onMainThread["page-dialog-return-behind"] = func() error {
		h, err := openHarnessDialog()
		if err != nil {
			return err
		}
		defer h.close()
		// Its tab goes behind another: the page has no place, its dialog stays on top.
		if err := shellPost(h, map[string]any{"type": "layout", "id": harnessPageID, "x": 0, "y": 0, "w": 0, "h": 0, "blocked": true}); err != nil {
			return err
		}
		h.turn(0.1)
		if r := h.responder(); r != "dialog" {
			return fmt.Errorf("its tab behind another: the keyboard is with the %s, want the dialog", r)
		}
		if err := shellPost(h, map[string]any{"type": "dialog-close", "id": harnessPageID, "key": "k1"}); err != nil {
			return err
		}
		h.turn(0.1)
		if r := h.responder(); r != "shell" {
			return fmt.Errorf("closed behind another tab: the keyboard is with the %s, want the shell", r)
		}
		return nil
	}
}

func TestPageDialogKeyboardGoesToTheShellBehindAnotherTab(t *testing.T) {
	runOnMainThread(t, "page-dialog-return-behind")
}

// Where the app draws over a page's dialog (a toast: components/plugin/PageDialogs.tsx sends its
// rectangles and corner radii), the dialog's view has a hole: it draws nothing there, a press there reaches the app's
// view under it, and the page hears neither the press nor the pointer moving there.
func TestPageDialogHoleIsTheApps(t *testing.T) { runOnMainThread(t, "page-dialog-hole") }

func init() {
	onMainThread["page-dialog-hole"] = func() error {
		h, err := openHarnessDialog()
		if err != nil {
			return err
		}
		defer h.close()
		layout := func(exclude []map[string]any) error {
			return shellPost(h, map[string]any{"type": "dialog-layout", "id": harnessPageID, "key": "k1", "x": 0, "y": 0, "w": 900, "h": 700,
				"shown": true, "top": true, "exclude": exclude})
		}
		if err := layout([]map[string]any{{"x": 660, "y": 600, "w": 220, "h": 64}}); err != nil {
			return err
		}
		h.turn(0.1)
		for _, tc := range []struct {
			name  string
			x, y  float64
			hit   string
			draws int
		}{
			{"in the hole", 700, 620, "shell", 0},
			{"just left of it", 655, 620, "dialog", 1},
			{"just above it", 700, 595, "dialog", 1},
			{"elsewhere", 100, 100, "dialog", 1},
		} {
			if got := h.hit(tc.x, tc.y); got != tc.hit {
				return fmt.Errorf("%s: a press reaches the %s, want the %s", tc.name, got, tc.hit)
			}
			if got := h.draws(tc.x, tc.y); got != tc.draws {
				return fmt.Errorf("%s: the dialog draws %d, want %d", tc.name, got, tc.draws)
			}
		}
		// A press: in the dialog the page's, in the hole the app's.
		h.press(100, 100)
		if p, s := h.eval("page", "pointers.splice(0)"), h.eval("shell", "shellPresses.splice(0)"); !strings.Contains(p, "down") || s != "[]" {
			return fmt.Errorf("a press in the dialog: the page heard %s, the shell %s; want the page alone", p, s)
		}
		h.press(700, 620)
		if p, s := h.eval("page", "pointers.splice(0)"), h.eval("shell", "shellPresses.splice(0)"); strings.Contains(p, "down") || s != "[[700,620]]" {
			return fmt.Errorf("a press in the hole: the page heard %s, the shell %s; want the shell alone", p, s)
		}
		// The dialog is modal: the keyboard is back in it once the app had the press.
		if r := h.responder(); r != "dialog" {
			return fmt.Errorf("a press in the hole: the keyboard is with the %s, want the dialog", r)
		}
		// The pointer moving: over the dialog the page hears it, over the hole not.
		h.move(120, 120)
		if p := h.eval("page", "pointers.splice(0)"); !strings.Contains(p, "move") {
			return fmt.Errorf("the pointer over the dialog: the page heard %s, want a move", p)
		}
		h.move(700, 620)
		h.move(710, 630)
		if p := h.eval("page", "pointers.splice(0)"); strings.Contains(p, "move") {
			return fmt.Errorf("the pointer over the hole: the page heard %s, want nothing", p)
		}
		// Toasts stack: where two holes overlap, the dialog draws nothing either.
		if err := layout([]map[string]any{{"x": 660, "y": 600, "w": 220, "h": 64}, {"x": 670, "y": 590, "w": 220, "h": 64}}); err != nil {
			return err
		}
		h.turn(0.1)
		for _, at := range [][2]float64{{700, 620}, {665, 620}, {700, 592}, {885, 620}} {
			if got, d := h.hit(at[0], at[1]), h.draws(at[0], at[1]); got != "shell" || d != 0 {
				return fmt.Errorf("two holes, at %v: a press reaches the %s and the dialog draws %d, want the shell and 0", at, got, d)
			}
		}
		// A toast's rounded corner: nothing under it draws the dim, so the dialog draws outside the
		// curve (centred at 672,612, radius 12) and not inside it. A press there is still the app's.
		if err := layout([]map[string]any{{"x": 660, "y": 600, "w": 220, "h": 64, "r": 12}}); err != nil {
			return err
		}
		h.turn(0.1)
		for _, tc := range []struct {
			name  string
			x, y  float64
			draws int
		}{
			{"outside the corner's curve", 661, 601, 1},
			{"just inside it", 666, 606, 0},
			{"in the middle", 700, 620, 0},
		} {
			if got, d := h.hit(tc.x, tc.y), h.draws(tc.x, tc.y); got != "shell" || d != tc.draws {
				return fmt.Errorf("a rounded hole, %s: a press reaches the %s and the dialog draws %d, want the shell and %d", tc.name, got, d, tc.draws)
			}
		}
		// The toast goes: the dialog is whole again.
		if err := layout(nil); err != nil {
			return err
		}
		h.turn(0.1)
		if got, d := h.hit(700, 620), h.draws(700, 620); got != "dialog" || d != 1 {
			return fmt.Errorf("without holes: a press reaches the %s and the dialog draws %d there, want the dialog and 1", got, d)
		}
		return nil
	}
}

// A toast over a page's dialog, as it slides in and out: the two documents draw in processes of their
// own, and the hole for the toast reaches the window a frame early or late. Where the page's window drew
// the dialog's dim, the hole uncovered the app undimmed beside the card and through it while it faded
// (the focused pane's blue line showed through the toast). The app's document draws the dim under its
// toasts and the page's window draws nothing there (components/plugin/PageDialogs.tsx, pagelib/dialog.tsx):
// at every step, in and out, with the hole a step behind and a step ahead, and with two toasts where one
// moves up, the window shows around and through the toast what it shows with the dim under it.
func TestPageDialogToastMovesOverTheDim(t *testing.T) { runOnMainThread(t, "page-dialog-toast-dim") }

// The documents of the toast test: the app's, opaque, with the focused pane's blue line where the toast
// comes and the dialog's dim (dimByApp), and the page's dialog with its frame, and its dim when dimByPage.
const toastShell = `(() => {
  document.body.style.cssText = "margin:0;height:100vh;background:#15181d";
  document.body.insertAdjacentHTML("beforeend",
    '<div style="position:fixed;left:0;right:0;top:640px;height:2px;background:#3b82f6"></div>' +
    '<div id=appdim style="position:fixed;inset:0;background:rgba(0,0,0,.5);display:none"></div>' +
    '<div id=t1 class=toast></div><div id=t2 class=toast></div>');
  const style = document.createElement("style");
  style.textContent = ".toast{position:fixed;left:640px;width:240px;height:64px;border-radius:12px;background:#2a2f36;display:none}";
  document.head.append(style);
  return true;
})()`

const toastDialog = `(() => {
  document.body.style.cssText = "margin:0;height:100vh;background:transparent";
  document.body.insertAdjacentHTML("afterbegin",
    '<div id=pagedim style="position:fixed;inset:0;background:rgba(0,0,0,.5);display:none"></div>' +
    '<div style="position:fixed;left:250px;top:100px;width:400px;height:200px;border-radius:12px;background:#1d2127"></div>');
  return true;
})()`

// toastAt is one toast's place and opacity at a step of its move: top is its box's top in CSS pixels.
type toastAt struct {
	id      string
	top     float64
	opacity float64
}

func init() {
	onMainThread["page-dialog-toast-dim"] = func() error {
		h, err := openHarnessDialog()
		if err != nil {
			return err
		}
		defer h.close()
		if h.eval("shell", toastShell) != "true" || h.eval("dialog", toastDialog) != "true" {
			return fmt.Errorf("the documents did not take the toast test's parts")
		}
		// Which document draws the dim, as the app's and the page's do now.
		h.eval("shell", `document.getElementById("appdim").style.display = "block"`)
		h.eval("dialog", `document.getElementById("pagedim").style.display = "none"`)
		if msg := toastSteps(h); msg != "" {
			return fmt.Errorf("%s", msg)
		}
		// The layering before: the page's window drew the dim, with a hole where the toast was. The test
		// tells it apart, or it proves nothing.
		h.eval("shell", `document.getElementById("appdim").style.display = "none"`)
		h.eval("dialog", `document.getElementById("pagedim").style.display = "block"`)
		if msg := toastSteps(h); msg == "" {
			return fmt.Errorf("with the dim in the page's window, the toast's move showed nothing undimmed: the test sees nothing")
		}
		return nil
	}
}

// toastSteps moves the toasts through their steps in, out and up, with the hole a step behind and a
// step ahead of the card, and says where the window shows other than it does with the dim under the
// toast: "" if nowhere.
func toastSteps(h *dialogHarness) string {
	in := func(p float64) toastAt { return toastAt{"t1", 600 + 24*(1-p), p} }
	moves := [][]toastAt{
		// In: it slides up 24px as it fades in.
		{in(0)}, {in(0.25)}, {in(0.5)}, {in(0.75)}, {in(1)},
		// Out: back down as it fades out.
		{in(0.75)}, {in(0.5)}, {in(0.25)}, {in(0)},
		// Two: a second comes below and the first moves up by its height and a gap.
		{{"t1", 600, 1}, {"t2", 624, 0.5}},
		{{"t1", 564, 1}, {"t2", 600, 1}},
		// The lower goes, and the upper moves down into its place.
		{{"t1", 580, 1}, {"t2", 612, 0.5}},
		{{"t1", 600, 1}},
	}
	holes := func(step []toastAt) []map[string]any {
		var out []map[string]any
		for _, t := range step {
			if t.opacity > 0 {
				out = append(out, map[string]any{"x": 640, "y": t.top, "w": 240, "h": 64, "r": 12})
			}
		}
		return out
	}
	for i, step := range moves {
		for _, lag := range []int{-1, 1} {
			at := i + lag
			if at < 0 || at >= len(moves) {
				continue
			}
			// The card where it is now, the hole where it was a step before or will be a step after.
			if err := shellPost(h, map[string]any{"type": "dialog-layout", "id": harnessPageID, "key": "k1", "x": 0, "y": 0, "w": 900, "h": 700,
				"shown": true, "top": true, "exclude": holes(moves[at])}); err != nil {
				return err.Error()
			}
			placeToasts(h, step)
			h.turn(0.05)
			got, err := h.composite(600, 540, 320, 160)
			if err != nil {
				return err.Error()
			}
			// What the window shows with the dim under the toast: the app's document with its dim, and
			// nothing of the page's window there.
			want, ok := dimmedUnder(h)
			if !ok {
				return "no picture of the app with its dim"
			}
			for k := range got {
				if far(got[k], want[k]) {
					return fmt.Sprintf("step %d, the hole a step %s: at (%d, %d) the window shows %v, with the dim under the toast %v",
						i, map[int]string{-1: "behind", 1: "ahead"}[lag], 600+k%320, 540+k/320, got[k], want[k])
				}
			}
		}
	}
	return ""
}

// placeToasts puts each toast at its step; a toast not named goes.
func placeToasts(h *dialogHarness, step []toastAt) {
	js := `(() => { for (const el of document.querySelectorAll(".toast")) el.style.display = "none";`
	for _, t := range step {
		js += fmt.Sprintf(`{ const el = document.getElementById(%q); el.style.display = "block"; el.style.top = "%vpx"; el.style.opacity = "%v"; }`, t.id, t.top, t.opacity)
	}
	h.eval("shell", js+" return true })()")
}

// dimmedUnder is the app's document in the test's region as it draws with its dim under the toasts,
// what is there now set back after.
func dimmedUnder(h *dialogHarness) ([]rgba, bool) {
	was := h.eval("shell", `document.getElementById("appdim").style.display`)
	h.eval("shell", `document.getElementById("appdim").style.display = "block"`)
	defer h.eval("shell", `document.getElementById("appdim").style.display = `+was)
	return h.snapshot("shell", 600, 540, 320, 160)
}

// far: two pixels differ by more than rounding in a snapshot.
func far(a, b rgba) bool {
	d := func(x, y uint8) int {
		if x > y {
			return int(x - y)
		}
		return int(y - x)
	}
	return d(a.r, b.r) > 3 || d(a.g, b.g) > 3 || d(a.b, b.b) > 3
}
