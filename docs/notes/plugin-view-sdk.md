# Plugin frontend SDK

Scope belongs to a surface. A plugin can declare a standalone global dashboard,
one or more views of a thread, or any combination of the existing scopes.
Pulse demonstrates this with `overview` and `activity`. Closing the thread
leaves the global board alone. The general board receives an empty context,
even when launched beside a thread. Its thread list comes from the explicit
`threads` event permission. A global plugin can also run without any grants.

Both kinds of custom document can import `@cf/view`, `@cf/ui`, `@cf/icons`,
React and React DOM. The shell supplies an import map before the author's
code. WebKit resolves `cf-sdk://v1/` from the GUI's embedded page library,
including shared React chunks. The scheme has no filesystem access and
exposes no page bridge. The module graph loads on demand, outside the plugin's
size budget. Linking `cf-sdk://v1/ui.css` opts into the component aliases, type
roles and styles. Live theme values still arrive through the document client.

`make pagelib` builds the SDK and generates its TypeScript declarations from
the same sources. The frontend scaffold ships those declarations alongside
optional development dependencies. It works with no installation. The
author guide in `internal/skills/files/code-foundry-plugin/reference/pages.md`
also shows how to bundle a TSX entry and keep React external.

Check both Pulse tabs side by side in light and dark themes. Pin two threads
on the board, drag one, then reorder using the grip's arrow keys. Close the
linked thread and verify the board survives. See [page state](plugin-page-state.md) for the
different lifetimes of pins and filters.
