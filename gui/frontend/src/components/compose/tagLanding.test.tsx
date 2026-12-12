import { act, cleanup, render, screen } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { createRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubLayout } from "@/test/composerWorld";
import { PromptEditor, type PromptEditorHandle } from "./PromptEditor";
import { tagLandingKey } from "./tagLanding";

beforeEach(() => {
  stubLayout();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const file = { tagKind: "file", projectId: "repo-cf", path: "poller.go" } as const;

function prompt(value: string) {
  const ref = createRef<PromptEditorHandle>();
  const onChange = vi.fn();
  const field = (text: string) => (
    <PromptEditor
      handleRef={ref}
      draftKey="thread:s"
      value={text}
      disabled={false}
      placeholder="Reply"
      triggers={["@"]}
      onChange={onChange}
      onPasteFiles={vi.fn()}
      onSubmit={vi.fn()}
      onPreviewChip={() => false}
      onCompletionKey={() => false}
      onTrigger={vi.fn()}
      completionAria={null}
    />
  );
  const view = render(field(value));
  const { editor } = screen.getByTestId("composer-input") as HTMLElement & { editor: Editor };
  const landed = () => tagLandingKey.getState(editor.state)?.find().map((d) => [d.from, String(editor.state.doc.nodeAt(d.from)?.attrs.kind)]);
  const restore = (text: string) => {
    view.rerender(field(text));
  };
  return { ref, editor, landed, onChange, restore };
}

it.each([false, true])("only the newest pick stays tinted as edits move it, with its own expiry (reduced %s)", (reduced) => {
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  const { ref, editor, landed, onChange } = prompt("See @p");
  act(() => {
    ref.current?.insertTag({ from: 5, to: 7 }, file);
  });
  expect(landed()).toEqual([[5, "file"]]);
  act(() => {
    vi.advanceTimersByTime(120);
    ref.current?.insertCite("c0123456789ab");
  });
  expect(landed()).toEqual([[7, "cite"]]);
  act(() => {
    vi.advanceTimersByTime(100);
    editor.commands.insertContentAt(1, "x");
    vi.advanceTimersByTime((reduced ? 300 : 320) - 101);
  });
  expect(landed()).toEqual([[8, "cite"]]);
  onChange.mockClear();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(landed()).toEqual([]);
  expect(onChange).not.toHaveBeenCalled();
});

it("finder insertion accounts for its leading space, selection takes over, undo and redo never retrigger", () => {
  const { ref, editor, landed } = prompt("See");
  act(() => {
    ref.current?.insertTagAtCaret(file);
  });
  expect(landed()).toEqual([[5, "file"]]);
  act(() => {
    editor.commands.setNodeSelection(5);
  });
  expect(landed()).toEqual([]);
  act(() => {
    expect(editor.commands.undo()).toBe(true);
    expect(editor.commands.redo()).toBe(true);
  });
  expect(landed()).toEqual([]);
});

it("draft tags load quietly and replacing the draft clears the current cue", () => {
  const token = "[poller.go](cf-file://repo-cf/poller.go)";
  const { ref, landed, restore } = prompt(token);
  expect(landed()).toEqual([]);
  act(() => {
    ref.current?.insertTagAtCaret(file);
  });
  expect(landed()).toEqual([[3, "file"]]);
  restore("See " + token);
  expect(landed()).toEqual([]);
});
