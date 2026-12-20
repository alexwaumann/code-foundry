# The browser suite and macOS window surfaces (2026-12-20)

WindowServer aborted on the Mac Studio (`WSIOSurfaceDebugTallyAndAbort`, "IOSurface leak and system
IOSurface limit reached") while agents ran browser tests. It held about 44,500 surfaces. The session
survived but was cut off from the screen: a black display with a live cursor, and only a restart helps.

**Cause.** `trace: "retain-on-failure"` films every test (a Playwright screencast) to keep the film of a
failed one. Under WebKit the surfaces of those frames are not given back until the browser closes,
and a worker keeps one browser for as long as its tests pass.

`ioclasscount IOSurface` prints how many surfaces the system has. An idle Mac has 60 to 140.

| Run | Peak |
|---|---|
| 149 tests, 4 workers, as it was (stopped) | 11,704 |
| 19 tests, 1 worker, as it was | 2,891 |
| The same, `--trace=off` | 433 |
| The same, trace without screenshots | 161 |
| 94 tests, 1 worker, trace without screenshots | 264, and flat |
| The whole suite (832 tests), 4 workers, trace without screenshots | 573 |

All of them come back when the browser closes.

**Decision.** The trace is kept for a failed test without its screenshots: the DOM snapshots before and
after each step, the console, the network and the sources are still there. Only the film strip is gone.

- Plain `page.screenshot()` holds nothing: 80 in a row left the count as it was.
- Do not turn on `video` or trace screenshots for the suite. For one test, `--trace on` is fine.
