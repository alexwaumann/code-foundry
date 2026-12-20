import { act, cleanup, render, screen } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { createRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubLayout } from "@/test/composerWorld";
import { PromptEditor, type PromptEditorHandle } from "./PromptEditor";

beforeEach(stubLayout);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function prompt(value: string) {
  const ref = createRef<PromptEditorHandle>();
  render(
    <PromptEditor
      handleRef={ref}
      draftKey="thread:s"
      value={value}
      disabled={false}
      placeholder="Reply"
      triggers={[]}
      onChange={vi.fn()}
      onPasteFiles={vi.fn()}
      onSubmit={vi.fn()}
      onPreviewChip={() => false}
      onCompletionKey={() => false}
      onTrigger={vi.fn()}
      completionAria={null}
    />,
  );
  const { editor } = screen.getByTestId("composer-input") as HTMLElement & { editor: Editor };
  return { handle: () => ref.current as PromptEditorHandle, editor };
}

// "Ask Claude" on a page whose thread was off screen: its prompt mounts with the request in it.
it.each(["focus", "focusCollapsed"] as const)("%s puts the caret after the text a prompt was mounted with", (how) => {
  const { handle, editor } = prompt("Please update the page");
  act(() => {
    handle()[how]();
  });
  editor.commands.insertContent(" now");
  expect(editor.getText()).toBe("Please update the page now");
});

it("focus leaves the caret where the user put it", () => {
  const { handle, editor } = prompt("Please update the page");
  act(() => {
    handle().focus();
  });
  editor.commands.setTextSelection(7);
  act(() => {
    editor.view.dom.blur();
    handle().focus();
  });
  editor.commands.insertContent(",");
  expect(editor.getText()).toBe("Please, update the page");
});
