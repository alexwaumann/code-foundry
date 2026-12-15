import { act, render } from "@testing-library/react";
import type { FileContents } from "@pierre/diffs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LargeFile } from "./LargeFile";

/** What the library's File was last given. */
let given: { file: FileContents; edit: boolean };
const drafts = new Map<string, string>();
/** Files being highlighted, and what ends each. */
const running = new Map<string, () => void>();

vi.mock("@pierre/diffs/react", async (original) => ({
  ...(await original<object>()),
  File: (props: typeof given) => {
    given = props;
    return null;
  },
}));
vi.mock("@/lib/codeEditor", () => ({ draftText: (key: string) => drafts.get(key) ?? null }));
vi.mock("./largeFiles", async (original) => ({
  ...(await original<object>()),
  largeFileHighlighted: (file: FileContents) => new Promise<void>((done) => running.set(file.contents, done)),
}));

const view = (contents: string, edit = false) => <LargeFile file={{ name: "a.ts", contents }} options={{}} edit={edit} editStateKey="k" />;
const finish = (contents: string) => act(async () => { running.get(contents)?.(); await Promise.resolve(); });
const shown = () => [given.file.contents, given.edit];

beforeEach(() => {
  drafts.clear();
  running.clear();
});

describe("LargeFile", () => {
  it("shows a text at once, and one that changed when the text before it has its colours", async () => {
    const { rerender } = render(view("1"));
    expect(shown()).toEqual(["1", false]);
    rerender(view("2"));
    rerender(view("3"));
    expect(shown()).toEqual(["1", false]);
    await finish("1");
    expect(shown()).toEqual(["3", false]);
    expect([...running.keys()]).toEqual(["1", "3"]);
  });

  it("opens the editor once the text has its colours, and leaves its document alone", async () => {
    const { rerender } = render(view("1", true));
    expect(shown()).toEqual(["1", false]);
    await finish("1");
    expect(shown()).toEqual(["1", true]);
    drafts.set("k", "1, edited");
    rerender(view("2", true));
    expect(shown()).toEqual(["1", true]);
    rerender(view("2"));
    expect(shown()).toEqual(["2", false]);
  });

  it("opens the editor on the draft it left", async () => {
    drafts.set("k", "1, edited");
    render(view("1", true));
    expect(shown()).toEqual(["1, edited", false]);
    await finish("1, edited");
    expect(shown()).toEqual(["1, edited", true]);
  });
});
