# Pages with a backend, and several actions from one click (2026-12-20)

## A page of a plugin with a backend has the app's operations

Reads, watches, `useResource` and `invoke` failed there with "read in Go". The user's decision: a page
should not go through Go for what the app knows; the backend adds what only it can do.

- **One record, `openPage`** (`internal/store/plugin/page_open.go`): a page while somebody has it open,
  of either kind. It holds what `FrontendPage` had for frontend-only pages. Its life is checked by
  the binding and the run of the plugin (`pageSession`), not by the kind.
- **Versions.** A frontend-only page has one version per document, one with a backend another for each
  model. The app's operations take any version of the open document, so a model update neither ends a
  watch nor refuses a call. `act`, `request`, dialogs, dictation and credentials still name the model
  that the page shows, since their answer may depend on it.
- **Trust** is as before: consent covers the whole API, with no new question. A disabled plugin has
  no open page and gets nothing.
- **A backend that stops, crashes or restarts** takes the page off the screen, as before: the app shows
  its notice there. So the page's reads and watches end with it, and start anew in the new document.
  Keeping them would mean keeping the page in view over a backend that is gone, which is another
  decision. A restart of the daemon keeps the document of both kinds.
- **A hidden tab**: the document of a page with a backend is closed, as before, and one without can be
  kept warm. A warm page would hold its surface's stream, which tells the backend that it is in view.
  `background` stays for frontend-only tabs for the same reason.
- `pr.revert` told the window which PR the tab shows from the model. A backend's model is its own, so
  that comes from the instance now.

## One click, several actions

The native view cleared the input with the first action. Now it only tells which input a message came
just after (`press`), still within 2 s, and the window has the rule (`components/plugin/pageGesture.ts`),
for plugin pages and self-contained HTML pages. The browser stand-in (`e2e/page-port.ts`) tells the
same, so it needs no copy of the rule.

- A click lets the page start actions for 2 s, for as long as one of them runs and for 2 s after that,
  up to a minute in all. A yes in a dialog that one opens counts as a click, and a no ends it.
- **The minute** stops a page that chains without end. **The no** stops one that asks again: without it
  a declined question would itself be an action that ended just now.
- It replaces the one-use tokens for a dialog's yes and a pick in the tab's menu.
- The keyboard is in the window after a question, not in the page, so what follows an action needs
  the page in view, and not its native focus. A hidden, replaced or captured page loses its click.
- **The same event twice.** A double click was always two inputs, so the old limit did not stop it. What
  does is that an event whose last call still runs is refused, by key.
- HTML pages in a frame (`/cf/v1/bridge.js`) allowed several already: their 5 s is not used up by an
  action. They have no time after an action, so a slow first one can leave the second without.
- A shortcut that a page forwards still needs a fresh input, and giving the keyboard to the window uses it up.
