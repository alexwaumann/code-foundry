// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, type RefObject } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { CompletionCard } from "./CompletionCard";
import type { EditorTrigger, PromptEditorHandle } from "./PromptEditor";
import { prEnterPicks } from "@/lib/tagCandidates";
import { useCompletion, type CompletionSource } from "./useCompletion";

afterEach(cleanup);

const AT: EditorTrigger = { char: "@", query: "READM", from: 0, to: 6 };

const files = (over: Partial<CompletionSource>): CompletionSource => ({
  char: "@",
  label: "Files",
  available: true,
  groups: [],
  query: null,
  searching: false,
  emptyText: "No threads or files match",
  ...over,
});

function Card({ source, trigger = AT }: { source: CompletionSource; trigger?: EditorTrigger }) {
  const editorRef = useRef({ insertTag: () => undefined, insertText: () => undefined } as unknown as PromptEditorHandle) as RefObject<PromptEditorHandle | null>;
  const completion = useCompletion(trigger, () => undefined, source, editorRef);
  return <CompletionCard completion={completion} />;
}

const hidden = (testId: string) => screen.getByTestId(testId).classList.contains("hidden");

// The keys before and after an answer are useCompletion.test.tsx's; this is what the card shows.
describe("CompletionCard while a file search is out or has failed", () => {
  it("a slow search says Searching… with the hints hidden; the rows replace it, with the hints", () => {
    const view = render(<Card source={files({ searching: true })} />);
    expect(screen.getByTestId("completion-searching").textContent).toBe("Searching…");
    expect(screen.queryByTestId("completion-item")).toBeNull();
    expect(hidden("completion-hints")).toBe(true);
    const groups = [{ key: "r", heading: null, items: [{ key: "README.md", label: "README.md", detail: "", tag: { tagKind: "file" as const, projectId: "r", path: "README.md" } }] }];
    view.rerender(<Card source={files({ query: "READM", groups })} />);
    expect(screen.queryByTestId("completion-searching")).toBeNull();
    expect(screen.getAllByTestId("completion-label").map((l) => l.textContent)).toEqual(["README.md"]);
    expect(hidden("completion-hints")).toBe(false);
  });

  it("a failed search answers with no matches: the source's empty text, no hints", () => {
    render(<Card source={files({ query: "READM", groups: [] })} />);
    expect(screen.getByTestId("completion-empty").textContent).toBe("No threads or files match");
    expect(hidden("completion-hints")).toBe(true);
  });
});

describe("CompletionCard under the pointer", () => {
  it("a row under a pointer at rest is not selected; a real move selects it", () => {
    const item = (path: string) => ({ key: path, label: path, detail: "", tag: { tagKind: "file" as const, projectId: "r", path } });
    render(<Card source={files({ query: "READM", groups: [{ key: "r", heading: null, items: [item("README.md"), item("README.ja.md")] }] })} />);
    const rows = () => screen.getAllByTestId("completion-item");
    const second = rows()[1];
    if (!second) throw new Error("no second row");
    fireEvent.pointerMove(document.body, { clientX: 200, clientY: 200 });
    fireEvent.pointerMove(second, { clientX: 200, clientY: 200 });
    fireEvent.mouseMove(second, { clientX: 200, clientY: 200 });
    expect(rows()[0]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.pointerMove(second, { clientX: 200, clientY: 201 });
    expect(rows()[1]?.getAttribute("aria-selected")).toBe("true");
  });
});

describe("CompletionCard file rows", () => {
  it("shows a row's note (ignored) at its right, and nothing for a row without one", () => {
    const item = (path: string, note?: string) => ({ key: path, label: path, detail: "", ...(note ? { note } : {}), tag: { tagKind: "file" as const, projectId: "r", path } });
    render(<Card source={files({ query: "READM", groups: [{ key: "r", heading: null, items: [item(".env.local", "ignored"), item("env.ts")] }] })} />);
    const rows = screen.getAllByTestId("completion-item");
    expect(rows.map((r) => r.querySelector('[data-testid="completion-note"]')?.textContent ?? null)).toEqual(["ignored", null]);
  });
});

describe("CompletionCard key hints on the # card", () => {
  const pr = (number: number) => ({ key: String(number), label: `#${String(number)}`, detail: "", tag: { tagKind: "pr" as const, slug: "o/r", number } });
  const prs = (numbers: readonly number[], query: string): CompletionSource => ({
    char: "#",
    label: "Pull requests",
    available: true,
    groups: [{ key: "prs", heading: null, items: numbers.map(pr) }],
    query,
    searching: false,
    emptyText: "",
    quietEmpty: true,
    enterPicks: prEnterPicks,
  });
  const hash = (query: string): EditorTrigger => ({ char: "#", query, from: 0, to: query.length + 1 });
  const glyph = () => screen.getAllByTestId("completion-item")[0]?.querySelector('[data-testid="completion-key"]')?.textContent;
  const footer = () => [...screen.getByTestId("completion-insert").querySelectorAll("kbd")].map((k) => k.textContent);

  it("#18 with #187 listed: Enter sends, so the row and the footer show only Tab", () => {
    render(<Card source={prs([187, 188], "18")} trigger={hash("18")} />);
    expect(glyph()).toBe("⇥");
    expect(footer()).toEqual(["⇥"]);
  });

  it("#187 typed exactly: Enter inserts it, on the row and in the footer", () => {
    render(<Card source={prs([187, 1870], "187")} trigger={hash("187")} />);
    expect(glyph()).toBe("⏎");
    expect(footer()).toEqual(["⏎", "⇥"]);
  });

  it("the @ card is as before: ⏎ on the row, both in the footer", () => {
    const item = (path: string) => ({ key: path, label: path, detail: "", tag: { tagKind: "file" as const, projectId: "r", path } });
    render(<Card source={files({ query: "READM", groups: [{ key: "r", heading: null, items: [item("README.md")] }] })} />);
    expect(glyph()).toBe("⏎");
    expect(footer()).toEqual(["⏎", "⇥"]);
  });
});
