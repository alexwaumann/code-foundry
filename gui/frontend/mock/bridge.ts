/**
 * GET /cf/v1/bridge.js: the daemon's page bridge script (internal/bridge calls.js and bridge.js),
 * read from the repository like the theme files (mock/theme.ts), so a mock page that loads it
 * runs the real script against the GUI's host (docs/notes/bridge-1-daemon.md). At /cf/bridge.js,
 * where a page from before there was a number in it loads it, the script knows that it is one.
 */
import { readFileSync } from "node:fs";

const script = ["calls.js", "bridge.js"].map((name) => readFileSync(new URL(`../../../internal/bridge/${name}`, import.meta.url), "utf8")).join("");
const scripts: Readonly<Record<string, string>> = { "/cf/v1/bridge.js": script, "/cf/bridge.js": "window.__cfOutdated = true;\n" + script };

/** GET of one of the script's two addresses; undefined for any other path. */
export function bridgeRoute(pathname: string): { type: string; body: string } | undefined {
  const body = Object.hasOwn(scripts, pathname) ? scripts[pathname] : undefined;
  return body === undefined ? undefined : { type: "text/javascript; charset=utf-8", body };
}

/** One `thread.wait` the mock held: its args, and whether its caller aborted it. */
export interface MockWait {
  args: Record<string, string>;
  aborted: boolean;
}

const waits: MockWait[] = [];

let held = false;

/** POST /__mock/waits/hold: thread.wait over Invoke is held (holdWait) instead of waiting for its thread. */
export function holdWaits(on: boolean): void {
  held = on;
}

export function waitsHeld(): boolean {
  return held;
}

/**
 * CommandService.Invoke("thread.wait") while waits are held: held until the caller aborts
 * the call, as the daemon's wait ends when its request is cancelled
 * (docs/notes/bridge-fix-frames.md), so e2e sees a page's cf:cancel reach the daemon.
 * GET /__mock/waits lists them.
 */
export function holdWait(args: Record<string, string>, signal: AbortSignal): Promise<never> {
  const w: MockWait = { args, aborted: false };
  waits.push(w);
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => {
      w.aborted = true;
      reject(new Error("the wait was cancelled"));
    });
  });
}

export function mockWaits(): readonly MockWait[] {
  return waits;
}

export function resetWaits(): void {
  waits.length = 0;
  held = false;
}
