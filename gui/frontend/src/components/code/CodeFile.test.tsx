import { act, render } from "@testing-library/react";
import type { FileContents } from "@pierre/diffs";
import { beforeEach, expect, it, vi } from "vitest";
import { CodeFile } from "./CodeFile";

/** What is drawn, and by which of the two. */
let drawn: [view: string, text: string];
/** Ends the highlighting of a large text. */
let finish: Map<string, () => void>;

vi.mock("./LargeFile", () => ({ LargeFile: ({ file }: { file: FileContents }) => { drawn = ["large", file.contents]; return null; } }));
vi.mock("@pierre/diffs/react", async (original) => ({ ...(await original<object>()), File: ({ file }: { file: FileContents }) => { drawn = ["small", file.contents]; return null; } }));
vi.mock("./largeFiles", () => ({
  isLargeFile: (text: string) => text.startsWith("large"),
  largeFile: (file: FileContents) => file,
  holdLargeFile: () => () => undefined,
  largeFilesReady: () => Promise.resolve(),
  largeFileHighlighted: ({ contents }: FileContents) => new Promise<void>((done) => finish.set(contents, done)),
}));
beforeEach(() => { finish = new Map(); });

const view = (contents: string) => <CodeFile name="a.ts" contents={contents} />;
const settle = () => act(async () => { await new Promise((next) => setTimeout(next)); });

it("keeps a file that grows large as it was until the large view has its colours", async () => {
  const app = render(view("small"));
  app.rerender(view("large 1"));
  await settle();
  expect(drawn).toEqual(["small", "small"]);
  finish.get("large 1")?.();
  await settle();
  expect(drawn).toEqual(["large", "large 1"]);
  // Once large it stays so.
  app.rerender(view("small again"));
  await vi.waitFor(() => { expect(drawn).toEqual(["large", "small again"]); });
});

it("draws a file that shrank again before then as the small one it is", async () => {
  const app = render(view("small"));
  app.rerender(view("large 1"));
  await settle();
  app.rerender(view("small 2"));
  finish.get("large 1")?.();
  await settle();
  expect(drawn).toEqual(["small", "small 2"]);
});
