# Drawing files

{{cf.provenance}}

For a page that shows code or Markdown files. The components come from `@cf/view`
(see [pages](pages.md)).

## Code

`Code` draws a file as the app does, in the current theme. It scrolls inside its
parent, so give the parent a height. Only the rows near the view are in the document,
and a file of 30,000 lines is fine. The highlighter loads with the first `Code`.

```jsx
<Code name="src/queue.ts" text={text} wrap={wrap}
  marked={{ start: 28, end: 35 }} reveal={jumps}
  onSelect={lines => setSelected(lines)} />
```

`marked` tints lines, counted from 1 with both ends included. `Code` scrolls to them
each time `reveal` changes, so count up to show the same line twice. `onSelect` lets the
reader select lines by number or text. It receives `{start, end}`, or null.
Pass `language` when the path does not tell it, such as "xml" for an SVG.

A view can be given another target while it is up, so let `name` and `text` follow
the model. Do not remount `Code` yourself. It keeps the place in each file by `name`, through
a reload and through edits to `text`, under the draft key `cf.code`. `useDraft` leaves that
key alone. If you call `cfView.rememberDraft` yourself, carry it over.

## Markdown

Put `Markdown` in an element with the class `cf-markdown` for the
app's document styles. Say where relative links and images go.

```jsx
<div className="cf-markdown">
  <Markdown text={text}
    resolveLink={href => href.startsWith("http") ? undefined : () => openFile(href)}
    resolveImage={src => images[src] ?? null} />
</div>
```

`resolveLink` gets each address as written. Return a function to run on a click, an
address for `onLink`, or null for plain text. `resolveImage` returns the address to load,
such as a `data:` URL, or null for the alt text. With either, undefined keeps the default.
`plugins/examples/reader` in the Code Foundry repository shows all of this.

## Copying

`copyText(text)` resolves to whether the text was copied. The system allows it only for a
few seconds after a click or key press in the page, so have the text ready.

```js
copyButton.onclick = async () => {
  note.textContent = await copyText(text) ? "Copied" : "Could not copy"
}
```
