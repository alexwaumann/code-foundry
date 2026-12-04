# Top bar alignment

A user reported that the top of the window did not look aligned: the traffic lights, the app
name, the sidebar toggle, the arrows and the space tabs did not read as one row.

## What was wrong

Measured in the real window (`make gui-drive`, macOS 27, zooms 90 to 150%): every element's
centre was on y=34, lights included. The row looked off for other reasons.

- The bar was 56px tall with its row centred at 34: 20px above the controls, 8px below. The 34
  was the pane headers' centre from when they shared the band with the lights; the panes have
  started under the bar since the top bar became its own row, so it centred on nothing.
- The lights sat 19px from the left edge and 27.5px from the top.
- Back and forward were 24px boxes with 14px icons beside 28px boxes with 16px icons.
- Box-to-box gaps ran 13, 12, 4, 0, 16: the toggle read as part of the history group.
- The name's box (17px, `leading-none`) landed on a half pixel (y=25.5).
- The bell's count was 14px text beside the tabs' 13px.

## Decisions

- The bar is 52px: the 28px controls with the 12px shell gap above and below. The row centres
  on 26, which is where the hidden-inset title bar puts the lights itself. At 100% a missed
  re-position is therefore invisible; the host still moves them at other zooms.
- One control size in the bar: a 28px box around a 16px icon.
- Groups are 12px apart: lights, name, toggle, back and forward (2px between the two), tabs.
  The toggle's right edge stays at 240, so the sidebar's minimum width is unchanged, and back's
  left edge is now the first pane's left edge (240 + the 12px gap).
- The name stays 17px (a 15px name was sketched and turned down: it narrowed the sidebar's
  minimum to 228) on its role's 20px line box, so it sits on whole pixels.
- The lights' position is also re-applied when the window gains or loses key or main.

## Gotchas

- `titleBand.ts` and `gui/trafficlights_darwin.go` each hold the band's height; both tests pin
  the numbers (`PaneHeader.test.tsx`, `trafficlights_darwin_test.go`).
- `CommandButton` draws its icon at `size-3.5`; the bar's history buttons override it with
  `[&_svg]:size-4`, which outranks the icon's own class.
- The lights are native and do not zoom: at 150% the name is nearly twice their height. Their
  centre tracks the row at every zoom.
- The row's geometry is checked in `e2e/shell-sizes.spec.ts`; the lights against it only in the
  real window (`docs/notes/gui-drive.md`, "Host checks").

## Follow-up: the lights at AppKit's position until the zoom changed

A user at a zoom other than 100% found the lights off the row after launch; they moved onto
it as soon as the zoom changed. Their position matched AppKit's own y=26: something laid
the title bar out again after the host had placed them, and none of the window notifications
the host listened to came with it. It did not reproduce on macOS 27 (after a relaunch at
150% the lights were on the row), so the cause on that machine is not known.

The fix does not depend on the cause: each button, and the title bar view they sit in, posts
its frame changes (`postsFrameChangedNotifications`), and the host puts the buttons back on
each one, then once more when the main queue next runs.

- The second, deferred pass is needed: with only the immediate one, a resize left the zoom
  button at AppKit's y (close and minimise were put back). AppKit placed it after the others
  without a notification reaching the observer.
- The window notifications stay, to find buttons AppKit makes anew.

Checked in the real window (`make gui-drive`, the saved zoom at 150%, row centre 39):

| Build | After launch | After a resize | After minimise and back |
| --- | --- | --- | --- |
| no observers at all | 39 | 26 | 26 |
| frame observers only, immediate pass | 39 | mixed (zoom button at 26) | mixed |
| frame observers only, with the deferred pass | 39 | 39 | 39 |
| as shipped (both kinds) | 39 | 39 | 39 |

Not checked: full screen and back, a display change, the window losing focus (the drive
cannot do them), and the user's machine itself.
