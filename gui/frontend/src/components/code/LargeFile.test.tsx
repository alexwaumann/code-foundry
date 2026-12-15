import { act, render } from "@testing-library/react";
import type { FileContents } from "@pierre/diffs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LargeFile } from "./LargeFile";
import { finishedRows, largeFilePool } from "./largeFiles";

/** What the library's File was last given, and the rows it was lent for it. */
let given: { file: FileContents; edit: boolean };
let rows: ReturnType<typeof finishedRows>;
const rerender = vi.fn();
const drafts = new Map<string, string>();
/** Files being highlighted, and what ends each. */
const running = new Map<string, () => void>();

vi.mock("@pierre/diffs/react", async (original) => {
  const { useLayoutEffect } = await import("react");
  return {
    ...(await original<object>()),
    File: (props: typeof given & { options: { onPostRender: (host: HTMLElement, view: { rerender: () => void }) => void } }) => {
      given = props;
      // As the library does: it takes the rows there are for the file, and draws.
      useLayoutEffect(() => {
        rows = finishedRows(props.file) ?? rows;
        props.options.onPostRender(document.createElement("div"), { rerender });
      }, [props.file, props.edit, props.options]);
      return null;
    },
  };
});
vi.mock("@/lib/codeEditor", () => ({ draftText: (key: string) => drafts.get(key) ?? null }));
vi.mock("./largeFiles", async (original) => {
  const real = await original<typeof import("./largeFiles")>();
  return {
    ...real,
    largeFileHighlighted: (file: FileContents) =>
      new Promise<void>((done) => {
        running.set(file.contents, () => void real.largeFileHighlighted(file).then(done));
      }),
  };
});

const options = {};
const view = (contents: string, edit = false, editStateKey = "k") => <LargeFile file={{ name: "a.ts", contents }} options={options} edit={edit} editStateKey={editStateKey} />;
const finish = async (contents: string) => {
  running.get(contents)?.();
  await act(() => vi.waitFor(() => { if (!rerender.mock.calls.length) throw new Error("not coloured yet"); }));
  rerender.mockClear();
};
const shown = () => [given.file.contents, given.edit];
/** The lines of the rows that have a colour. */
const coloured = () => rows?.flatMap((row, at) => (JSON.stringify(row).includes("color:") ? [at + 1] : []));

beforeEach(async () => {
  drafts.clear();
  running.clear();
  rerender.mockClear();
  rows = null;
  largeFilePool().inspectCaches().fileCache.clear();
  await largeFilePool().initialize();
});

describe("LargeFile", () => {
  it("shows a text that changed at once, with the colours its lines had", async () => {
    const app = render(view("let a = 1;\nlet b = 2;"));
    expect(shown()).toEqual(["let a = 1;\nlet b = 2;", false]);
    await finish("let a = 1;\nlet b = 2;");
    app.rerender(view("let a = 1;\nlet c = 3;\nlet b = 2;"));
    expect(shown()).toEqual(["let a = 1;\nlet c = 3;\nlet b = 2;", false]);
    expect(coloured()).toEqual([1, 3]);
    await finish("let a = 1;\nlet c = 3;\nlet b = 2;");
    expect(coloured()).toEqual([1, 2, 3]);
  });

  it("highlights one text to its end, then the last one", async () => {
    const app = render(view("let a1;"));
    app.rerender(view("let a2;"));
    app.rerender(view("let a1;\nlet a3;"));
    expect(shown()).toEqual(["let a1;\nlet a3;", false]);
    expect([...running.keys()]).toEqual(["let a1;"]);
    await finish("let a1;");
    expect([...running.keys()]).toEqual(["let a1;", "let a1;\nlet a3;"]);
  });

  it("opens the editor on the rows there are, and puts the colours into them", async () => {
    render(view("let d = 1;\n\nlet e;", true));
    expect(shown()).toEqual(["let d = 1;\n\nlet e;", true]);
    expect(coloured()).toEqual([]);
    const opened = rows;
    // A line the editor has drawn since is a row of its own.
    const edited = { type: "element" as const, tagName: "div", properties: {}, children: [] };
    const editors = [...(opened ?? [])];
    editors[2] = edited;
    await finish("let d = 1;\n\nlet e;");
    rows = editors;
    expect(coloured()).toEqual([1]);
    expect(editors[2]).toBe(edited);
  });

  it("leaves the editor's document alone, and shows the file's text after it", () => {
    const app = render(view("let f;", true));
    drafts.set("k", "let f; // edited");
    app.rerender(view("let g;", true));
    expect(shown()).toEqual(["let f;", true]);
    app.rerender(view("let g;"));
    expect(shown()).toEqual(["let g;", false]);
  });

  it("opens the editor on the draft it left", () => {
    drafts.set("k", "let h; // edited");
    render(view("let h;", true));
    expect(shown()).toEqual(["let h; // edited", true]);
  });
});
