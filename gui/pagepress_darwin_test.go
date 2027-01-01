package main

import (
	"fmt"
	"testing"
)

// A press in a plugin's page that does not have the keyboard (the user was in another pane) gives
// it to the page once, as the press lands: nothing focuses the page a second time, which would
// close what the press opened there, a menu (Radix's closes on a focus outside it). The shell hears
// the press (enter) and moves the pane's focus; it sends the page nothing back for that
// (e2e/keyboard-way-back.spec.ts, from the other pane), and a return that came would change nothing
// while the page has the keyboard (pageview_darwin.m).
func TestPagePressFromTheShellFocusesThePageOnce(t *testing.T) {
	runOnMainThread(t, "page-press-once")
}

// The page: a button whose press opens a "menu" that takes the keyboard and closes on any focus
// outside it, and the window's focus and blur as the page hears them. The press's default is
// prevented, as Radix's trigger does, or WebKit would take the keyboard off to a button that
// cannot hold it.
const pressPage = `<!doctype html><html><body style="margin:0"><button id=more style="position:fixed;left:20px;top:20px;width:120px;height:40px">More</button><script>
window.events = [];
window.menu = false;
addEventListener("focus", (e) => { if (e.target === window) events.push("focus"); }, true);
addEventListener("blur", (e) => { if (e.target === window) events.push("blur"); }, true);
document.getElementById("more").addEventListener("pointerdown", (e) => {
  e.preventDefault();
  const m = document.createElement("div");
  m.id = "menu";
  m.tabIndex = -1;
  document.body.append(m);
  menu = true;
  events.push("open");
  m.focus();
});
document.addEventListener("focusin", (e) => { if (menu && e.target.id !== "menu") { menu = false; events.push("closed"); } });
</script></body></html>`

func init() {
	onMainThread["page-press-once"] = func() error {
		h, ok := openDialogHarness()
		if !ok {
			return fmt.Errorf("no harness window")
		}
		defer h.close()
		if err := shellPost(h, map[string]any{"type": "mount", "id": harnessPageID, "srcDoc": pressPage, "dialogs": true,
			"name": "Test page", "scheme": "dark", "background": "#202020", "packageSession": "s1"}); err != nil {
			return err
		}
		if err := waitFor(h, "page", "typeof window.events", `"object"`); err != nil {
			return err
		}
		h.quiet()
		if err := shellPost(h, map[string]any{"type": "layout", "id": harnessPageID, "x": 0, "y": 52, "w": 900, "h": 648, "blocked": false}); err != nil {
			return err
		}
		h.turn(0.2)
		if r := h.responder(); r != "shell" {
			return fmt.Errorf("before the press: the keyboard is with the %s, want the shell", r)
		}
		shellHeard(h)
		h.eval("page", "events.splice(0)")
		if at := h.hit(80, 92); at != "page" {
			return fmt.Errorf("a press on the page's button reaches the %s", at)
		}
		h.press(80, 92)
		h.turn(0.2)
		if r := h.responder(); r != "page" {
			return fmt.Errorf("the press: the keyboard is with the %s, want the page", r)
		}
		if enter := saidType(shellHeard(h), "enter"); len(enter) != 1 {
			return fmt.Errorf("the press: the shell heard %v, want one enter", enter)
		}
		// The press reaches the page before the window's focus does: WebKit tells the page that it
		// has the keyboard after it handed the press on.
		if got := h.eval("page", "[events.join(), menu, document.activeElement.id]"); got != `["open,focus",true,"menu"]` {
			return fmt.Errorf("the press: the page has %s, want the menu open with the keyboard, then its window's focus once", got)
		}
		// What the shell sends to give the page the keyboard: the page has it already.
		if err := shellPost(h, map[string]any{"type": "return", "id": harnessPageID}); err != nil {
			return err
		}
		h.turn(0.2)
		if got := h.eval("page", "[events.join(), menu, document.activeElement.id]"); got != `["open,focus",true,"menu"]` {
			return fmt.Errorf("a return after the press: the page has %s, want no more events and the menu open with the keyboard", got)
		}
		return nil
	}
}
