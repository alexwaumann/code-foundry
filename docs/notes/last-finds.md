# Four last finds of the fuzz round (2026-12-20)

## ⌘F in every HTML page

`page-find.md`, "An HTML page". The search moved to `internal/preview/find.js`, since `go:embed`
cannot reach the GUI's folder. The app imports it from there, as it does `internal/bridge/calls.js`.

## The keyboard goes back into a page

A click in a page, ⌘K, Escape, and what was typed then was lost: the palette gives the focus back to
what had it in the app's document, and a page is a web view of its own. The same for a dialog that a
page's own action opens, and for menus. `watchKeyboard` in `NativePage.tsx`:

- It knows that the page has the keyboard (`enter`, or a chord that came with it), and where the
  app's focus rests meanwhile. Once the palette, dialog or menu is gone and the focus is there again,
  or nowhere, the page gets the keyboard (`return` in `pageview_darwin.m`).
- A press or a focus anywhere else in the app ends that, so a command that moved the keyboard on
  purpose keeps it, also when it does so later.
- It waits for the layout that unblocks the page. A dialog is in the document until its closing
  animation has ended, and the window gives a page under one no keyboard.
- `return` is no input of the user's in the page, so it is good for no action.

Gotchas, each found only in the real window:

- **`element.focus()` in the app's document takes the native keyboard from a page.** To put the focus on
  the page's place as the page is entered looked right in jsdom, and lost what was typed after the click.
- A Radix modal without a trigger gives the focus to nothing when it closes, not to what had it.
- The browser stand-in (`e2e/page-port.ts`) has an iframe for a page, which is an element that can have
  the focus, so the palette always worked there. An e2e test of this would pass without the fix.

Left as it is: a chord that opens nothing (⌘B), and an Escape that neither the page nor the app has a
use for, also leave the keyboard with the app. After Tab into a page, with nothing in it focused yet,
the page passes the keyboard on as it gets it back (`pageHost.js`, the edges).

## Follow-ups

The backdrop of Ember's Follow-ups is the scrim of every modal (`modal-backdrop.md`).

## A daemon restart

`plugin-page-restarts.md`, "Its watches keep still for five seconds".
