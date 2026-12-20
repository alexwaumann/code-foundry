# Find in a page (2026-12-20)

⌘F, ⌘G and ⇧⌘G in a plugin's page, in a self-contained one and in any other HTML page. Before, they did nothing there:
WebKit's find is not in a WKWebView by itself, and the app's finds do not see another web view.

## Who does what

- **The app has the keys and the bar.** `page.find`, `page.find.next` and `page.find.previous` share
  the chords of `thread.find` (`command.SharedChords`). The page's client hears which keys are theirs
  (`cf:view:findKeys`, from the user's own bindings) and takes them in the first listener that the
  window has, in the capture phase, so a page's `preventDefault` or `stopPropagation` comes too late.
  The bar is `FindBarView`, docked over the page, which gets that much shorter.
- **The page's side does the finding** (`internal/preview/find.js`, in front of `pageClient.js` or
  `frame.js`): it reads,
  matches, marks and scrolls next to the document. The window hears only `{id, index, total, capped}`,
  and checks it: an answer to an older query, or one that does not add up, is not used. A page that
  does not answer leaves the bar usable with no count.
- **The document that has the keyboard is searched**, else the one that had it last, else the one on
  screen (`stores/pageFind.ts`). Two panes have a bar each.
- Escape gives the keyboard back to the page (`return` in `pageview_darwin.m`), selects the match, and
  counts as no click of the user's in the page.

## One small API: `view.onFind(element, { texts, element, reveal })`

The lane offered "say your matches" or "draw everything while the bar is open". This is neither: a
list says the text of all its items, where an item is if it is drawn, and how to get it drawn. The app
does all of the matching, so smart case, counting, steps and marks are the same in each page, and an
author has no query, no numbers and no state. Drawing everything would undo what a virtual list is for.

- It belongs to an element. The page's drawn text is read in the document's order, and where an
  element with items comes, its items are put in place of what is drawn in it. So several lists and the
  text between them are one order and one count by construction. Inside a list no other is looked for.
- The answer is the texts themselves, at once. There is no slow part, so no count that grows as parts
  answer: a part that throws, or gives something else than texts, has none, and the others are not held up.
  Whoever has not loaded its data has nothing to find yet, and a later change is read like any other.
- `useFind(ref, items)` registers after every render, so it is never a render behind.
- `Code`, `Diff`, and `VirtualList` with `getText`, use it, as do the bundled File Viewer's log, table
  and JSON tree.

## Reading a page

- Text as it is drawn: white space as one space where CSS draws it so, a line break between blocks,
  closed `details`, `display: none`, `visibility: hidden`, `content-visibility: hidden` and what is only
  for a screen reader left out, open shadow roots and slots followed. Fields are not searched.
- In slices of 8 ms, at most 300,000 nodes and 8 million characters; past that, or past 10,000
  matches, the count has a "+". A changed page is read again 100 ms later, or four times what the last
  reading took. One keystroke searches what was read and does not read again.
- The current match is kept as a place (a text node, or an item's text), so it stays the match when
  things come and go above it.
- Marks are CSS highlights, 2,000 of them around the current one. WebKit misdraws one in a run of about
  10,000 characters, so lines longer than 5,000 have none; they are still found and scrolled to.

## An HTML page

A page of the user's or an agent's, with `bridge.js` or without, gets the same bar and the same search.

- The daemon writes `find.js` in front of `frame.js` into each document that a frame navigates to, so
  it runs before anything of the page's, its `<meta>` policy included. `frame.js` takes it off the
  window and passes it the shell's messages. The marks are a constructed style sheet, which a page's
  `style-src` does not stop, and have colours of their own where the page does not use the theme.
- `HtmlFrame` speaks to a document once that has answered its ping, and to no other: one that is
  loading, and one that went to another site, is not searched, and the query does not go there.
- In a tab the keys are the page's anywhere in the tab. A page open over its thread has them only while
  the keyboard is in it or in its bar: on the thread's side of it, ⌘F is still the thread's. Escape in
  the bar closes the bar and not the page.
- The page shares its window with the search, so it can post a key or a count of its own. A key counts
  only while the user is in the page, as each chord does (`page-frame-keys.md`): it can open the bar,
  which takes the keyboard from it, and step. A count is checked as any page's. The page can read the
  query, as it can read whatever is typed in it.
- `onFind` is not in `bridge.js`: a page that draws some of a list is found in what it draws. Frames
  inside the page are not searched, but ⌘F pressed in one opens the bar of the page around it.

## Not searched

- The PDF kind of the File Viewer: the browser draws it.
- A diff's files that were not loaded yet, the lines that a patch leaves out, and an author's `inserts`.
- The preview of the Pull Requests page as a plugin gives its lists no `getText` yet.

## Gotchas

- Focus leaving an iframe clears its focused element in WebKit; leaving a web view does not. So the
  e2e stand-in (`e2e/page-port.ts`) cannot show that the focus goes back to the same element.
- `findKeys` and `findEnd` are sent only to a document that needs them. A document can go on to show
  another tab, so this is kept by document and not by view.
- The three verbs are not in the agents' index (`NoIndex`): it is at its size budget, and an agent reads
  a page in other ways.
