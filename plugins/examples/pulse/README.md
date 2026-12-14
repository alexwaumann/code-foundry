# Pulse

The overview uses React, `@cf/ui` and the host's live thread feed.
Right-click its tab to change the filter. The SDK adds those actions
alongside Code Foundry's own controls. Start with the shared controls for
the app’s theme and keyboard behavior. Use `view.dialogs` for window-wide
confirmation or writing, and a `Popover` for a picker next to a button. `VirtualList`
renders the recent rows near the viewport. Keep filter and pin state outside
the rows so scrolling can unmount them. The activity tab uses `useThread`
to follow one linked thread on the same source-wide grant.

The `threads.read` capability supplies the live list and linked thread.
Remove `terminals.open` from `plugin.json` if you remove task terminals.
No dependency install or build step is required to run it.

```sh
code-foundry plugin dev "$PWD" --watch --follow=false
code-foundry plugin pulse show overview
```

With the app open, use new output directories for each visual review. For
the second command set `thread` to an existing thread ID.

```sh
code-foundry plugin surface pulse overview --design ./overview-images
code-foundry plugin surface pulse activity --thread "$thread" --design ./detail-images
```

Compare light and dark at both widths. Check the empty state, long titles
and a busy list. Pin two threads, use arrows on a drag handle to reorder them,
and reopen the tab to verify the saved order. Check that the linked view
opens the intended thread. Screenshots never invoke commands.
