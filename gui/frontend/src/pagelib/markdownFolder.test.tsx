import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { slug } from "./headingIds";
import { loadSDK } from "./testSDK";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const snap = {
  instance: "reader/file/file:1:/r/docs/a.md", version: 1, model: {}, state: null, draft: null,
  reads: ["file.stat"], commands: ["file.open", "url.open"], actions: [], requests: [], theme: {},
};

async function openPage() {
  const sdk = await loadSDK();
  // `Markdown` loads it when first drawn: here, so that no wait below is for the parser to load.
  await import("./MarkdownBody");
  sdk.deliver("snapshot", snap);
  const last = (type: string) => sdk.sent(type).at(-1) as unknown as { id: number; command: string; args: object };
  return {
    ...sdk, last,
    answer(type: "read" | "invoke", result: object) { sdk.deliver("response", { id: last(type).id, result: { asked: false, exitCode: 0, message: "", ...result } }); },
    link: (name: string) => screen.findByRole("link", { name }),
  };
}
const soon = (check: () => void) => act(() => vi.waitFor(check));

it("takes a link for a path beside the document unless it is an address, with the lines it names", async () => {
  await loadSDK();
  const { linkLines, localPath } = await import("./markdownLinks");
  expect(["C%23.md", "Q%26A%3F.md?raw=1#L2", "img%20%231%20%26%202.png", "a%2523%2Bb%3Dc.md"].map(localPath)).toEqual(["C#.md", "Q&A?.md", "img #1 & 2.png", "a%23+b=c.md"]);
  expect(["docs/a%20b.md#x", "../a.png?raw=1", "100%.png", "https://a.example/x", "//a.example", "#top", "mailto:a@b.example"].map(localPath))
    .toEqual(["docs/a b.md", "../a.png", "100%.png", null, null, null, null]);
  expect(["a.ts#L28", "a.ts#L28-L35", "a.ts#L2-3", "a.ts", "a.md#Lines", "a.ts#L0"].map(linkLines))
    .toEqual([{ line: 28 }, { line: 28, endLine: 35 }, { line: 2, endLine: 3 }, {}, {}, {}]);
});

describe("a document with a folder", () => {
  it("opens its links where they lead, and says why one did not", async () => {
    const page = await openPage();
    const onLinkError = vi.fn();
    render(<div className="cf-markdown"><page.Markdown base="/r/docs" onLinkError={onLinkError}
      text="[code](../src/a%20b.ts#L28-L35) [web](https://a.test/x) [mail](mailto:a@b.example) [none](//) [down](#down)" /></div>);
    fireEvent.click(await page.link("code"));
    expect(page.last("invoke")).toMatchObject({ command: "file.open", args: { path: "../src/a b.ts", base: "/r/docs", line: 28, endLine: 35 } });
    page.answer("invoke", { ok: false, error: "Nothing is there." });
    await soon(() => { expect(onLinkError.mock.calls).toEqual([[""], ["Nothing is there."]]); });
    fireEvent.click(await page.link("web"));
    expect(page.last("invoke")).toMatchObject({ command: "url.open", args: { url: "https://a.test/x" } });
    page.answer("invoke", { ok: true, data: null });
    await soon(() => { expect(onLinkError.mock.calls.slice(2)).toEqual([[""]]); });
    fireEvent.click(await page.link("down"));
    expect(onLinkError.mock.calls.slice(3)).toEqual([[""]]);
    expect(screen.getAllByRole("link")).toHaveLength(3);
  });

  it("leaves to the other properties what they decide", async () => {
    const page = await openPage();
    const [onLink, own] = [vi.fn(), vi.fn()];
    const ui = render(<div className="cf-markdown"><page.Markdown base="/r" onLink={onLink} resolveLink={(href) => (href === "own.md" ? own : href === "no.md" ? null : undefined)}
      resolveImage={(src) => (src === "own.png" ? "data:image/png;base64,AA" : src === "no.png" ? null : undefined)} image={(src) => <i>{src}</i>}
      text="[web](https://a.test/) [own](own.md) [no](no.md) ![a](own.png) ![no](no.png) ![web](https://a.test/b.png)" /></div>);
    fireEvent.click(await page.link("web"));
    fireEvent.click(await page.link("own"));
    expect(onLink).toHaveBeenCalledExactlyOnceWith("https://a.test/");
    expect(own).toHaveBeenCalledOnce();
    expect(page.counts("invoke")).toBe(0);
    expect(screen.queryByRole("link", { name: "no" })).toBeNull();
    expect([...ui.container.querySelectorAll("i")].map((el) => el.textContent)).toEqual(["data:image/png;base64,AA", "https://a.test/b.png"]);
    expect(ui.container.querySelector("img")).toBeNull();
    expect(page.counts("read")).toBe(0);
  });

  it("goes to a heading, the second of a name and one in HTML too", async () => {
    const page = await openPage();
    const shown: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { shown.push(this.id || this.tagName); };
    const ui = render(<div className="cf-markdown"><page.Markdown base="/r"
      text={'[a](#run-it) [b](#run-it-1) [c](#gr%C3%B6%C3%9Fe) [d](#mine) [e](#gone) [f](#user-content-fn-1)\n\n# Run `it`\n\n## Run it\n\n# Größe\n\n<h2 id="mine">Other</h2>\n\nNote[^1]\n\n[^1]: Text'} /></div>);
    for (const name of ["a", "b", "c", "d", "e", "f"]) fireEvent.click(await page.link(name));
    expect(shown).toEqual(["user-content-run-it", "user-content-run-it-1", "user-content-größe", "user-content-mine", expect.stringMatching(/fn-1$/)]);
    expect(ui.container.querySelector("#run-it")).toBeNull();
    expect(slug("`file.open` & more")).toBe("fileopen--more");
  });

  it("shows images from the disk and the web, as wide as they were given", async () => {
    const page = await openPage();
    const ui = render(<page.Markdown base="/r" text={'![one](img/a%20b.png?raw=1) <img src="two.png" width="120" alt="two"> ![web](https://a.test/c.png) ![old](http://a.test/d.png)'} />);
    await screen.findByText("old");
    // One after another, so that a document with many never has too many calls waiting.
    await soon(() => { expect(page.last("read")).toMatchObject({ command: "file.stat", args: { path: "img/a b.png", base: "/r" } }); });
    expect(page.counts("read")).toBe(1);
    page.answer("read", { ok: true, data: { path: "/r/x.png", exists: true, dir: false, url: "http://x/1", etag: "1" } });
    await soon(() => { expect(page.last("read")).toMatchObject({ args: { path: "two.png" } }); });
    page.answer("read", { ok: true, data: { path: "/r/x.png", exists: true, dir: false, url: "http://x/2", etag: "1" } });
    await soon(() => { expect(ui.container.querySelectorAll("img")).toHaveLength(3); });
    expect([...ui.container.querySelectorAll("img")].map((img) => [img.alt, img.getAttribute("src"), img.getAttribute("width")])).toEqual([
      ["one", "http://x/1", null], ["two", "http://x/2", "120"], ["web", "https://a.test/c.png", null],
    ]);
    expect(ui.container.textContent).toContain("old");
    // It stops loading once Code Foundry has restarted, and then has another address.
    fireEvent.error(screen.getByAltText("two"));
    await soon(() => { expect(page.counts("read")).toBe(3); });
    page.answer("read", { ok: true, data: { path: "/r/x.png", exists: true, dir: false, url: "http://x/3", etag: "1" } });
    await soon(() => { expect(screen.getByAltText("two").getAttribute("src")).toBe("http://x/3"); });
  });

  it("names an image that is not there", async () => {
    const page = await openPage();
    const ui = render(<page.Markdown base="/r" text="See ![A plan](plan.png)" />);
    await screen.findByText(/See/);
    await soon(() => { expect(page.counts("read")).toBe(1); });
    page.answer("read", { ok: false, error: "Nothing is there.", code: "not-found" });
    await soon(() => { expect(ui.container.querySelector("[data-missing-image]")?.textContent).toBe("A plan"); });
  });
});
