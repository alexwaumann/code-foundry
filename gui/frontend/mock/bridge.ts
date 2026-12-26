/**
 * GET /cf/v1/bridge.js: the daemon's page bridge script (internal/bridge calls.js and bridge.js),
 * read from the repository like the theme files (mock/theme.ts), so a mock page that loads it
 * runs the real script against the GUI's host. At /cf/bridge.js, where a page from before there
 * was a number in it loads it, the script knows that it is one.
 */
import { readFileSync } from "node:fs";

const script = ["calls.js", "bridge.js"].map((name) => readFileSync(new URL(`../../../internal/bridge/${name}`, import.meta.url), "utf8")).join("");
const scripts: Readonly<Record<string, string>> = { "/cf/v1/bridge.js": script, "/cf/bridge.js": "window.__cfOutdated = true;\n" + script };

/** GET of one of the script's two addresses; undefined for any other path. */
export function bridgeRoute(pathname: string): { type: string; body: string } | undefined {
  const body = Object.hasOwn(scripts, pathname) ? scripts[pathname] : undefined;
  return body === undefined ? undefined : { type: "text/javascript; charset=utf-8", body };
}

/** One plugin command of a page's that the mock held: its name, args, and whether its caller aborted it. */
export interface MockHeld {
  name: string;
  args: Record<string, string>;
  aborted: boolean;
}

const calls: MockHeld[] = [];

let held = false;

/** POST /__mock/page-commands/hold: a page's plugin command is held (holdCommand) instead of run. */
export function holdCommands(on: boolean): void {
  held = on;
}

export function commandsHeld(): boolean {
  return held;
}

/**
 * A page's plugin command while they are held: held until the caller aborts the call, as the
 * daemon's command ends when its request is cancelled, so e2e sees a page's cf:cancel or reload
 * reach the daemon. GET /__mock/page-commands lists them.
 */
export function holdCommand(name: string, args: Record<string, string>, signal: AbortSignal): Promise<never> {
  const c: MockHeld = { name, args, aborted: false };
  calls.push(c);
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => {
      c.aborted = true;
      reject(new Error("the command was cancelled"));
    });
  });
}

export function mockHeldCommands(): readonly MockHeld[] {
  return calls;
}

export function resetHeldCommands(): void {
  calls.length = 0;
  held = false;
}
