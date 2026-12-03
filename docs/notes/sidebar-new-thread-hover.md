# Sidebar: New thread and search answer as buttons

> A user said the sidebar's New thread control did not feel like a button, and asked for
> its key. Agreed from the thread-sidebar-toggles sketches (round 1, section 1, option A;
> round 2, section 1): the same row at rest, a stronger hover, and the key as plain text.

## Decisions

* **Stronger hover, same rest.** New thread, the agent search row (`SearchNav`) and the
  rail's two buttons fill to `cf-sidebar-row-selected` on hover (thread rows keep
  `cf-sidebar-row-hover`), and their muted glyph brightens to the sidebar foreground. A
  press goes a step further: the selected fill with 6% of the foreground mixed in
  (`color-mix`, there is no slot for it). The classes live in `sidebar/menuLook.ts` so the
  four controls cannot drift. The press replaces the ghost button's `cf-control-active`,
  which was much stronger than the hover.
* **The key as plain text.** New thread's row ends in its key, `formatChord` of the
  command's first binding (`useCommandChord("thread.new")`), so a rebind follows and an
  unbound command shows none. `text-caption-sm`, the sidebar's muted foreground at 70% at
  rest (there is no fainter slot; `/70` has precedent), the full muted on hover. It is
  `aria-hidden`: the button's name stays "New thread". Never a `<kbd>` chip; no e2e
  asserts that (the `layout.spec.ts` check the earlier note named is gone), the vitest does.
* **No key on the search row.** It shows what is being searched; there is no room.
* **Rail tooltips name the key** as the footer's palette and settings do
  (docs/notes/sidebar-rail.md): New thread through `CommandButton withKey` ("New Thread
  ⌘N"), Search through the same `useCommandChord` + `formatChord` ("Search Threads ⇧⌘F",
  search.open's default). While an agent search has something to say the tooltip stays
  that search's words, no key: it names the search, not the command.
* **The rail's plus is muted at rest** like the search glyph beside it and the expanded
  row's plus (it was the full foreground), so the hover has somewhere to brighten to; it is
  the foreground while the new-thread composer shows.
* **Departure from round 2's sketch.** It drew the Search tooltip with no key ("Search
  Threads has no key today"); search.open is bound to cmd+shift+f, so the tooltip names it.

## Verification

`make check`; vitest: `Sidebar.test.tsx` (the key, a rebind, none when unbound, no
`<kbd>`), `rail/SidebarRail.test.tsx` (both tooltips, a rebind, unbound, an active search).
`e2e/sidebar-new-thread-hover.spec.ts` is SHOTS only, for the PR's screenshots.
