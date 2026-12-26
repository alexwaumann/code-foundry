import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import source from "../../../../../internal/preview/find.js?raw";
import { matchOffsets } from "@/lib/threadFind";
import type { FindItems } from "@/pagelib/view";
import type { PageFind } from "./pageCalls";

function found<T>(el: T | null): T {
  if (el === null) throw new Error("not in the page");
  return el;
}
const byId = (id: string) => found(document.getElementById(id));

/** The document's own part of the find, with the shell's end in the test's hands. Where things are on screen is e2e/page-find.spec.ts's. */
class Marks {
  priority = 0;
  readonly ranges: Range[];
  constructor(...ranges: Range[]) { this.ranges = ranges; }
}
let marks: Map<string, Marks>;
let ends: (() => void)[] = [];

beforeEach(() => {
  marks = new Map();
  vi.stubGlobal("Highlight", Marks);
  vi.stubGlobal("CSS", { highlights: marks });
  vi.stubGlobal("CSSStyleSheet", class { replaceSync() { /* the colours */ } });
  document.adoptedStyleSheets = [];
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 10, 10, 10);
  document.elementFromPoint = () => null;
});
afterEach(() => {
  for (const end of ends.splice(0)) end();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function open(html = "") {
  document.body.innerHTML = html;
  const reportError = vi.fn();
  const bridge = { reportError } as unknown as { __cfFind: PageFind };
  const listeners: ((e: Partial<KeyboardEvent>) => void)[] = [];
  const on = (type: string, run: (e: Partial<KeyboardEvent>) => void) => { if (type === "keydown") listeners.push(run); };
  // oxlint-disable-next-line typescript/no-implied-eval
  (new Function("window", "addEventListener", "removeEventListener", source) as (...globals: unknown[]) => void)(bridge, on, () => {});
  const send = vi.fn<(type: string, fields: object) => void>();
  const chord = vi.fn<(e: KeyboardEvent) => void>();
  const find = bridge.__cfFind({ send, chord, nextTask: (run) => { setTimeout(run); } });
  const receive = (type: string, fields: object = {}) => { find.receive({ type: "cf:view:" + type, ...fields }); };
  ends.push(() => { receive("findEnd"); });
  let id = 0;
  return {
    send, chord, receive, reportError, onFind: find.onFind, listeners,
    query: (query: string) => { receive("find", { id: ++id, query }); },
    step: (step: 1 | -1, query: string) => { receive("find", { id, query, step }); },
    /** What it last said: "2 of 3". */
    count: () => {
      const last = send.mock.lastCall?.[1] as { id: number; index: number; total: number; capped: boolean } | undefined;
      return last?.id === id ? `${String(last.index + 1)} of ${String(last.total)}${last.capped ? "+" : ""}` : "";
    },
  };
}
const marked = (name = "cf-page-find") => marks.get(name)?.ranges.map(String) ?? [];
const current = () => marks.get("cf-page-find-current")?.ranges[0];

describe("the drawn text", () => {
  it("counts, marks and steps around in the document's order", async () => {
    const page = open("<h1>One fox</h1><p>two <b>fo</b>x</p><p>no</p><p>Fox three</p>");
    page.query("fox");
    await vi.waitFor(() => { expect(page.count()).toBe("1 of 3"); });
    expect(marked()).toEqual(["fox", "fox", "Fox"]);
    page.step(1, "fox");
    expect(page.count()).toBe("2 of 3");
    expect(current()?.startContainer.textContent).toBe("fo");
    page.step(-1, "fox");
    page.step(-1, "fox");
    expect(page.count()).toBe("3 of 3");
    page.step(1, "fox");
    expect(page.count()).toBe("1 of 3");
  });

  it.each([
    ["spaces as one where the page draws one", "<p>a   red\n  fox</p>", "a red fox", 1],
    ["a no-break space as a space", "<p>red&nbsp;fox</p>", "red fox", 1],
    ["not across blocks", "<div>red</div><div>fox</div>", "redfox", 0],
    ["not across a line break", "<p>red<br>fox</p>", "redfox", 0],
    ["a capital letter makes it exact", "<p>Fox fox</p>", "Fox", 1],
    ["without one it is not", "<p>Fox FOX fox</p>", "fox", 3],
    ["nothing of what is not drawn", "<p hidden>fox</p><p style='visibility:hidden'>fox</p><script type='x'>fox</script><template>fox</template><textarea>fox</textarea><select><option>fox</select>", "fox", 0],
    ["what shows inside something hidden", "<div style='visibility:hidden'>fox<p style='visibility:visible'>fox</p></div>", "fox", 1],
    ["the summary of what is closed", "<details><summary>fox</summary>fox</details><details open><summary>fox</summary>fox</details>", "fox", 3],
    ["text for a screen reader only", "<span style='position:absolute;overflow:hidden;width:1px;height:1px'>fox</span>", "fox", 0],
  ])("%s", async (_what, html, query, total) => {
    const page = open(html);
    page.query(query);
    await vi.waitFor(() => { expect(page.count()).toBe(`${total ? "1" : "0"} of ${String(total)}`); });
  });

  it("goes into open shadow roots, and to what their slots have", async () => {
    const page = open("<p>fox 1</p><div id=host><b>fox 3</b></div>");
    const root = byId("host").attachShadow({ mode: "open" });
    root.innerHTML = "<i>fox 2</i><slot></slot>";
    page.query("fox");
    await vi.waitFor(() => { expect(page.count()).toBe("1 of 3"); });
    page.step(1, "fox");
    expect(current()?.startContainer.textContent).toBe("fox 2");
    page.step(1, "fox");
    expect(current()?.startContainer.textContent).toBe("fox 3");
  });

  it("follows the page while it changes, and stays at the match it was at", async () => {
    const page = open("<p>fox a</p><p id=b>fox b</p>");
    page.query("fox");
    await vi.waitFor(() => { expect(page.count()).toBe("1 of 2"); });
    page.step(1, "fox");
    document.body.insertAdjacentHTML("afterbegin", "<p>fox new</p>");
    await vi.waitFor(() => { expect(page.count()).toBe("3 of 3"); });
    expect(current()?.startContainer.textContent).toBe("fox b");
    byId("b").remove();
    await vi.waitFor(() => { expect(page.count()).toMatch(/ of 2$/); });
  });

  it("goes on from where it is as the query grows", async () => {
    const page = open("<p>fo</p><p>fox</p><p>fox</p>");
    page.query("fo");
    await vi.waitFor(() => { expect(page.count()).toBe("1 of 3"); });
    page.step(1, "fo");
    page.query("fox");
    await vi.waitFor(() => { expect(page.count()).toBe("1 of 2"); });
    expect(current()?.startContainer.parentElement).toBe(document.body.children[1]);
  });

  it("stops counting at ten thousand, and marks nothing on a line that WebKit would misdraw", async () => {
    const page = open(`<p>${"x ".repeat(10_001)}</p>`);
    page.query("x");
    await vi.waitFor(() => { expect(page.count()).toBe("1 of 10000+"); });
    expect(marked()).toEqual([]);
    expect(current()).toBeUndefined();
  });

  it("matches as the app's other finds do", async () => {
    for (const [text, query] of [["aaaa", "aa"], ["İstanbul istanbul", "istanbul"], ["Straße STRASSE", "ss"], ["ΑΣ ας", "ας"], ["a.b a+b", "a.b"]] as const) {
      const page = open("<p></p>");
      found(document.querySelector("p")).textContent = text;
      page.query(query);
      const { length } = matchOffsets(text, query);
      await vi.waitFor(() => { expect(page.count(), `${query} in ${text}`).toBe(`${length ? "1" : "0"} of ${String(length)}`); });
      page.receive("findEnd");
    }
  });

  it("leaves nothing behind, and puts the reader on the match", async () => {
    const page = open("<div tabindex=0 id=box><p>a fox</p></div>");
    page.query("fox");
    await vi.waitFor(() => { expect(marked()).toEqual(["fox"]); });
    page.receive("findEnd", { select: true });
    expect([...marks.keys()]).toEqual([]);
    expect(document.adoptedStyleSheets).toEqual([]);
    expect(getSelection()?.toString()).toBe("fox");
    expect(document.activeElement?.id).toBe("box");
    const said = page.send.mock.calls.length;
    document.body.append("fox");
    await new Promise((done) => { setTimeout(done, 150); });
    expect(page.send).toHaveBeenCalledTimes(said);
  });
});

/** A list that draws only what it was last asked for. */
function list(id: string, texts: readonly string[], more: Partial<FindItems> = {}) {
  const box = byId(id);
  const reveal = vi.fn((index: number) => {
    box.innerHTML = `<p data-i="${String(index)}"></p>`;
    found(box.firstElementChild).textContent = texts[index] ?? "";
  });
  return { box, reveal, items: { texts: () => texts, element: (index: number) => box.querySelector(`[data-i="${String(index)}"]`), reveal, ...more } };
}

describe("lists that say their items", () => {
  it("two of them and the text around them are one search, from top to bottom", async () => {
    const page = open("<p>fox 0</p><ul id=a></ul><p>fox 3</p><ul id=b></ul><p>fox 5</p>");
    const a = list("a", ["none", "fox 1", "", "fox 2"]);
    const b = list("b", ["fox 4", "none"]);
    // Not in the order of the page.
    page.onFind(b.box, b.items);
    page.onFind(a.box, a.items);
    page.query("fox");
    await vi.waitFor(() => { expect(page.count()).toBe("1 of 6"); });
    const at = (n: number) => vi.waitFor(() => { expect(current()?.startContainer.textContent).toBe(`fox ${String(n)}`); });
    await at(0);
    for (const n of [1, 2, 3, 4, 5, 0]) {
      page.step(1, "fox");
      await at(n);
      expect(page.count()).toBe(`${String(n + 1)} of 6`);
    }
    for (const n of [5, 4, 3, 2]) {
      page.step(-1, "fox");
      await at(n);
    }
    expect(a.reveal.mock.calls).toEqual([[1], [3]]);
    expect(b.reveal.mock.calls).toEqual([[0]]);
  });

  it("brings out the match of the query that the bar opens on, which a list has not drawn", async () => {
    const page = open("<ul id=a></ul>");
    const a = list("a", ["none", "fox"]);
    page.onFind(a.box, a.items);
    // The page's first query, with no empty one before it.
    page.query("fox");
    await vi.waitFor(() => { expect(current()?.startContainer.textContent).toBe("fox"); });
    expect(page.count()).toBe("1 of 1");
    expect(a.reveal.mock.calls).toEqual([[1]]);
  });

  it("brings out the first match of a list that says its items once the bar is open", async () => {
    const page = open("<ul id=a></ul>");
    page.query("fox");
    await vi.waitFor(() => { expect(page.count()).toBe("0 of 0"); });
    const a = list("a", ["none", "fox"]);
    page.onFind(a.box, a.items);
    await vi.waitFor(() => { expect(current()?.startContainer.textContent).toBe("fox"); });
    expect(a.reveal.mock.calls).toEqual([[1]]);
  });

  it("marks the match that the count names, in an item with several", async () => {
    const page = open("<ul id=a></ul>");
    const a = list("a", ["fox fox", "x fox"]);
    page.onFind(a.box, a.items);
    page.query("fox");
    await vi.waitFor(() => { expect(page.count()).toBe("1 of 3"); });
    page.step(1, "fox");
    await vi.waitFor(() => { expect(current()?.startOffset).toBe(4); });
    expect(marked()).toEqual(["fox", "fox"]);
  });

  it("the outer of two answers for both", async () => {
    const page = open("<div id=a><ul id=b></ul></div>");
    const a = list("a", ["fox"]), b = list("b", ["fox", "fox"]);
    page.onFind(a.box, a.items);
    page.onFind(b.box, b.items);
    page.query("fox");
    await vi.waitFor(() => { expect(page.count()).toBe("1 of 1"); });
  });

  it("one that is hidden or gone counts nothing, and the current match stays", async () => {
    const page = open("<ul id=a></ul><p>fox b</p><ul id=c></ul>");
    const a = list("a", ["fox", "fox"]), c = list("c", ["fox"]);
    const end = page.onFind(a.box, a.items);
    page.onFind(c.box, c.items);
    page.query("fox b");
    await vi.waitFor(() => { expect(page.count()).toBe("1 of 1"); });
    page.query("fox");
    await vi.waitFor(() => { expect(page.count()).toBe("3 of 4"); });
    c.box.hidden = true;
    await vi.waitFor(() => { expect(page.count()).toBe("3 of 3"); });
    end();
    await vi.waitFor(() => { expect(page.count()).toBe("1 of 1"); });
    c.box.hidden = false;
    page.onFind(a.box, a.items);
    await vi.waitFor(() => { expect(page.count()).toBe("3 of 4"); });
  });

  it("stays on an item that moved", async () => {
    const page = open("<ul id=a></ul>");
    const a = list("a", ["fox 1", "fox 2"]);
    page.onFind(a.box, a.items);
    page.query("fox");
    await vi.waitFor(() => { expect(page.count()).toBe("1 of 2"); });
    page.step(1, "fox");
    page.onFind(a.box, { ...a.items, texts: () => ["fox 0", "fox 1", "x", "fox 2"] });
    await vi.waitFor(() => { expect(page.count()).toBe("3 of 3"); });
  });

  it("one that fails, or gives something else, counts as none and does not hold up the rest", async () => {
    const page = open("<ul id=a></ul><ul id=b></ul><ul id=c></ul><p>fox</p>");
    page.onFind(byId("a"), { texts: () => { throw new Error("broken"); }, element: () => null, reveal: () => {} });
    page.onFind(byId("b"), { texts: () => "fox" as unknown as string[], element: () => null, reveal: () => {} });
    page.onFind(byId("c"), { texts: () => [null, 7, "fox"] as unknown as string[], element: () => null, reveal: () => {} });
    page.query("fox");
    await vi.waitFor(() => { expect(page.count()).toMatch(/ of 2$/); });
    expect(page.reportError).toHaveBeenCalledWith(new Error("broken"));
  });

  it("refuses what is no element or has no items", () => {
    const { onFind } = open("<ul id=a></ul>");
    expect(() => onFind(document.body, {} as FindItems)).toThrow("three functions");
    expect(() => onFind(null as unknown as Element, list("a", []).items)).toThrow(TypeError);
  });
});

it("the app's keys never reach the page, and others do", () => {
  const page = open();
  page.receive("findKeys", { keys: [{ codes: ["KeyF"], key: "f", meta: true, ctrl: false, alt: false, shift: false }] });
  const press = (more: object) => {
    const e = { isTrusted: true, isComposing: false, code: "KeyF", key: "f", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), ...more };
    for (const listener of page.listeners) listener(e);
    return e.stopImmediatePropagation.mock.calls.length && e.preventDefault.mock.calls.length;
  };
  expect(press({})).toBe(1);
  expect(page.chord).toHaveBeenCalledTimes(1);
  expect(press({ shiftKey: true })).toBe(0);
  expect(press({ code: "KeyG", key: "g" })).toBe(0);
  expect(press({ isTrusted: false })).toBe(0);
  expect(page.chord).toHaveBeenCalledTimes(1);
});
