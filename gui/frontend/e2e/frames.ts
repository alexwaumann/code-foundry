import type { Locator, Page } from "@playwright/test";

/** For tests that the colours of a large text, which come after it, change nothing but colour. */

/**
 * Keeps large texts without colours until the returned function is called: the turns in which
 * they are highlighted (pagelib/code/turns.ts) do not come. Nothing else posts a 0.
 */
export async function holdColours(page: Page): Promise<() => Promise<void>> {
  await page.addInitScript(() => {
    let held: MessagePort[] | null = [];
    const posts = Object.getOwnPropertyDescriptor(MessagePort.prototype, "postMessage")?.value as (...args: unknown[]) => void;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
      if (held && args[0] === 0) held.push(this);
      else Reflect.apply(posts, this, args);
    };
    Object.assign(window, {
      __letColoursCome: () => {
        const ports = held ?? [];
        held = null;
        for (const port of ports) port.postMessage(0);
      },
    });
  });
  return () => page.evaluate("__letColoursCome()");
}

interface Seen {
  /** What differed from the first frame, colour aside: the frame, the part, before and after. */
  changes: string[];
  plainAtFirst: boolean;
}

/** Looks at the view after each frame is painted, until its rows have had their colours for a while. */
export const watch = (within: Locator) => within.evaluate((box) => new Promise<Seen>((done) => {
  const roots = () => [...box.querySelectorAll("diffs-container")].flatMap(({ shadowRoot }) => shadowRoot ?? []);
  const scroller = [box, ...box.querySelectorAll<HTMLElement>("*")].find((el) => /auto|scroll/.test(getComputedStyle(el).overflowY)) as HTMLElement;
  if (roots().length === 0) throw new Error("nothing is drawn");
  let first: Map<string, string> | null = null;
  const changes: string[] = [];
  let frame = 0;
  let after = 0;
  let plainAtFirst = false;
  const look = () => {
    const rows = [...roots().flatMap((root) => [...root.querySelectorAll<HTMLElement>("[data-line], [data-column-number], [data-separator]")]), ...box.querySelectorAll<HTMLElement>("[data-diff-file]")];
    const code = rows.filter((el) => el.dataset.line !== undefined && el.textContent.trim() !== "");
    const has = code.length > 0 && code.every((el) => el.querySelector("span[style*=color]"));
    const now = new Map<string, unknown>([
      ["scroll", [scroller.scrollTop, scroller.scrollHeight]],
      ["sideways", roots().flatMap((root) => [...root.querySelectorAll("[data-code]")]).map((el) => [el.scrollLeft, el.scrollWidth])],
      ["selection", String(getSelection())],
      ["focus", document.activeElement?.getAttribute("data-testid")],
      ...rows.map((el, i): [string, unknown] => { const at = el.getBoundingClientRect(); return [`row ${String(i)}`, [el.dataset.line, el.dataset.lineIndex, at.x, at.y, at.width, at.height]]; }),
    ].map(([part, is]) => [part as string, JSON.stringify(is)]));
    if (!first) {
      first = now as Map<string, string>;
      plainAtFirst = !code.some((el) => el.querySelector("span[style*=color]"));
    }
    for (const part of new Set([...first.keys(), ...now.keys()])) {
      if (first.get(part) !== now.get(part) && changes.length < 10) changes.push(`${String(frame)} ${part}: ${String(first.get(part))} -> ${String(now.get(part))}`);
    }
    frame++;
    if (has && ++after > 30) done({ changes, plainAtFirst });
    else requestAnimationFrame(tick);
  };
  const painted = new MessageChannel();
  painted.port1.onmessage = look;
  const tick = () => { painted.port2.postMessage(1); };
  tick();
}));
