import { expect, type Locator } from "@playwright/test";

/**
 * Waits until a thread's timeline has stopped moving: two frames with no scroll and the same height.
 * WebKit drops a wheel that lands just after the list's own scroll to its bottom (the rows measured
 * as a chat opens or a draft comes back), and the list then follows its bottom as before.
 */
export async function untilStill(timeline: Locator): Promise<void> {
  await expect.poll(() => timeline.evaluate((el) => new Promise<boolean>((still) => {
    let moved = false;
    const scrolled = () => { moved = true; };
    el.addEventListener("scroll", scrolled);
    const height = el.scrollHeight;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.removeEventListener("scroll", scrolled);
      still(!moved && el.scrollHeight === height);
    }));
  }))).toBe(true);
}
