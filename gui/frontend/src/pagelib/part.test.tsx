import { act, cleanup, render, screen } from "@testing-library/react";
import { Suspense, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Code } from "./Code";
import { Diff } from "./Diff";
import { MarkdownText } from "./MarkdownText";
import { part } from "./part";
import { codeBody, diffBody, markdownBody } from "./parts";

vi.mock("./code/CodeBody", () => ({ default: () => <p>code</p> }));
vi.mock("./code/DiffBody", () => ({ default: () => <p>diff</p> }));
vi.mock("./MarkdownBody", () => ({ default: () => <p>markdown</p> }));

afterEach(cleanup);

type Module = { default: (props: { text: string }) => ReactElement };
const Shown = ({ text }: { text: string }) => <p>{text}</p>;
/** In a Suspense, which a part must never fall back to: React holds back what comes after a fallback. */
const shown = ({ Body }: ReturnType<typeof part<{ text: string }>>) => <Suspense fallback={<p>suspended</p>}><Body text="drawn" fallback={<p>waiting</p>} /></Suspense>;
/** What the first render committed. */
const first = (ui: ReactElement) => render(ui).container.textContent;

describe("a part", () => {
  it("is drawn in the first render once it is loaded", async () => {
    const one = part(() => Promise.resolve({ default: Shown }));
    await one.load();
    expect(first(shown(one))).toBe("drawn");
  });

  it("shows its own fallback until it is loaded, and never suspends", async () => {
    let resolve: (module: Module) => void = () => undefined;
    const one = part(() => new Promise<Module>((done) => { resolve = done; }));
    expect(first(shown(one))).toBe("waiting");
    await act(async () => { resolve({ default: Shown }); await Promise.resolve(); });
    expect(screen.getByText("drawn")).toBeTruthy();
  });

  it("comes in beside what the page has without taking anything from it: the text typed, its selection and the focus", async () => {
    let resolve: (module: Module) => void = () => undefined;
    const { Body } = part(() => new Promise<Module>((done) => { resolve = done; }));
    render(<div><textarea aria-label="Note" /><Body text="drawn" fallback={<p>waiting</p>} /></div>);
    const note = screen.getByLabelText<HTMLTextAreaElement>("Note");
    note.focus();
    note.value = "Why this?";
    note.setSelectionRange(4, 8);
    await act(async () => { resolve({ default: Shown }); await Promise.resolve(); });
    expect(screen.getByText("drawn")).toBeTruthy();
    expect(screen.getByLabelText("Note")).toBe(note);
    expect([note.value, note.selectionStart, note.selectionEnd, document.activeElement]).toEqual(["Why this?", 4, 8, note]);
  });

  it("throws where it is drawn when it cannot be loaded", async () => {
    const one = part<{ text: string }>(() => Promise.reject(new Error("no part")));
    await one.load().catch(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(shown(one))).toThrow("no part");
  });

  it("is loaded once, however often it is asked for", async () => {
    let loads = 0;
    const { load } = part(() => { loads++; return Promise.resolve({ default: Shown }); });
    await Promise.all([load(), load()]);
    await load();
    expect(loads).toBe(1);
  });
});

describe("once its part is loaded, the first render draws", () => {
  it("Code", async () => {
    await codeBody.load();
    expect(first(<Code name="a.ts" text="" />)).toBe("code");
  });

  it("Diff", async () => {
    await diffBody.load();
    expect(first(<Diff name="d" files={[]} />)).toBe("diff");
  });

  it("Markdown", async () => {
    await markdownBody.load();
    expect(first(<MarkdownText text="# a" />)).toBe("markdown");
  });
});
