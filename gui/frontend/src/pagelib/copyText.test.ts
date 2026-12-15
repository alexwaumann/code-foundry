import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./copyText";

/** The copy command as WebKit runs it in a click: a copy event, taken when it is cancelled. */
function command(allowed: boolean) {
  const taken: string[] = [];
  const run = vi.fn(() => {
    if (!allowed) return false;
    const data = new Map<string, string>();
    const event = Object.assign(new Event("copy", { bubbles: true, cancelable: true }), { clipboardData: { setData: (type: string, value: string) => data.set(type, value) } });
    document.dispatchEvent(event);
    taken.push(data.get("text/plain") ?? "");
    return true;
  });
  Object.assign(document, { execCommand: run });
  return taken;
}
const clipboard = (value: unknown) => { Object.defineProperty(navigator, "clipboard", { value, configurable: true }); };
afterEach(() => { clipboard(undefined); Reflect.deleteProperty(document, "execCommand"); });

describe("copyText", () => {
  it("says whether the clipboard took the text", async () => {
    const taken = command(true);
    const writeText = vi.fn(() => Promise.resolve());
    clipboard({ writeText });
    expect(await copyText("a")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("a");
    // Long after a click.
    clipboard({ writeText: () => Promise.reject(new Error("NotAllowedError")) });
    expect(await copyText("a")).toBe(false);
    expect(taken).toEqual([]);
  });
  it("runs the copy command in a document without a clipboard, and leaves later copies alone", async () => {
    const taken = command(true);
    const done = copyText("a\nb");
    expect(taken).toEqual(["a\nb"]);
    expect(await done).toBe(true);
    const later = new Event("copy", { cancelable: true });
    document.dispatchEvent(later);
    expect(later.defaultPrevented).toBe(false);
    command(false);
    expect(await copyText("a")).toBe(false);
  });
});
