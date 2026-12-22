# One Escape, once (2026-12-22)

Two e2e tests failed on main in some runs. One was a bug in the app, the other a race in the
test.

## The digit that a permission prompt lost

`thread-prompts.spec.ts` "keyboard: the editor keeps its digits…" failed at different lines: the
prompt had no focus after an Escape, or 2 or 3 did nothing on it. A log of the page's key and
focus events showed a second Escape in every failing run, with `isTrusted` false, up to 300 ms
after the test's own. It came from `Tip` (`components/ui/tooltip.tsx`).

A tooltip is Radix's topmost dismissable layer until its fade out ends, and only the topmost
layer hears Escape. So that a menu under a tooltip closed too, `Tip` sent the Escape again to the
focused element once the tooltip had gone. But that element had heard the first one already
(Radix only marks it as handled), so whatever does not look at `defaultPrevented` acted twice.
With the pointer resting on the attach button: 2 on the prompt, Escape backs out of the session
review, the second Escape gives the keyboard to the composer, and the next 1, 2 or 3 is typed
there. In the test the tooltip was the attach button's, fading out after Tab and Shift+Tab, so it
depended on how long the fade took.

Now the tooltip is taken away in the window's capture phase, before Radix's listener on the
document, and the one real Escape goes on: to the next Radix layer, or to what has the focus,
in order with the keys around it. It goes without its fade. Radix's layers look again whether
they are topmost on its `dismissableLayer.update` event, a frame later when left alone, so `Tip`
sends that event itself inside `flushSync`. That name is Radix's own: `tooltip.test.tsx` ("the same
Escape closes the menu under an open tooltip") fails if an update changes it.

`PullRequestsPage.test.tsx` said that an open tooltip keeps the first Escape from the page's
filter. It looked before the second one was sent: four frames later the filter was cleared then
too. The test now expects one Escape to do both.

Not changed: the thread card (`SidebarRow`) and the composer's tag tooltips (`TagView`) have their
own markup. They never sent an Escape again, so with one open a menu or dialog under it still
needs a second Escape.

Runs of the test at background priority, 8 workers: before, 8 of 310 failed at those lines (and
others ran out of time while the app loaded). After, none did. With the pointer on the attach
button: before 16 of 16, after 0 of 16.

## The review dialog's width

`ember-review.spec.ts` "review keeps focus in Ember…" made the window narrow, waited for the two
images to stack, and measured the dialog: 456 px of content in 380. The images stack by a
container query, in the same layout as the resize. The list of files goes from a 260 px rail
beside the file to a list above it on the next render (`useWidth`, a ResizeObserver and state).
Sampled on every frame, 16 of 16 runs had one render of rail and stacked images together, with
120 px for the file's header, and then the settled layout with nothing sticking out: the header is
380 px, the name gives way and Before / Both / After stay whole. The test now waits for the list to
be on top (`data-layout`) before it measures. Before, 5 of 120 failed with 16 workers; after, 0 of 120.
