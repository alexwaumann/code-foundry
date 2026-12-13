# Reply visuals and Page links

Use a visual when a chart or diagram makes the answer easier to understand.
Each invocation appends one immutable snapshot, including on a repeat with
the same title or identical HTML. Supply a fragment directly or on stdin.

```sh
code-foundry view.visual --title 'Response times' --html - <<'HTML'
<div data-tabs>
  <section data-tab="Median">
    <svg viewBox="0 0 320 32" aria-label="Median 90 ms">
      <rect width="90" height="22" rx="4" fill="var(--cf-accent)"/>
      <text x="98" y="16">90 ms</text>
    </svg>
  </section>
  <section data-tab="Tail">
    <details><summary>95th percentile</summary><p>220 ms</p></details>
  </section>
</div>
HTML
```

The existing ShowHtml RPC carries markup or an absolute file path. A nonblank
fragment up to 256 KiB goes through the turn writer without file lookup, Page
ownership, reuse or mutation. The thread item JSON and wire payload keep the
original markup. Older path items need no migration. Ship daemon and GUI together.

ReplyVisual parses into an inert template and builds fresh DOM using an allowlist
of text, tables, layout, details, SVG geometry and inline styling. It inherits
theme variables and uses the thread's scroller. Scripts, external resources,
forms, URLs, IDs, classes, style sheets and bridge calls are unsupported. Use
a file-backed Page for interactive apps, persistent state or custom JavaScript.
Open on a Page row mounts DedicatedHtml with existing navigation, consent,
storage, source, reload and tab controls. On Mac this uses the native viewer.

Tab choice and disclosure state last only while mounted. Cite uses the normal
item ID, offsets and context. Inactive panels remain in the text index so a
return to source can reopen ancestors after remount. [Region citations](region-citations.md)
use the same reveal path with an element anchor and a normalized rectangle.
Browser coverage lives in reply-visual.spec.ts, citations.spec.ts and region-citations.spec.ts.
