import { act, cleanup, render, screen } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { createRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubLayout } from "@/test/composerWorld";
import { PromptEditor, type PromptEditorHandle } from "./PromptEditor";

/** The prompt's own edits are followed; what lib/dictatedText.ts makes of them is its test's. */
beforeEach(stubLayout);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function prompt(value = "") {
  const ref = createRef<PromptEditorHandle>();
  const onChange = vi.fn<(text: string) => void>();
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
  const handle = () => {
    if (!ref.current) throw new Error("no prompt");
    return ref.current;
  };
  const at = (word: string) => {
    let found = -1;
    editor.state.doc.descendants((n, pos) => {
      const i = n.isText ? (n.text ?? "").indexOf(word) : -1;
      if (i >= 0) found = pos + i;
    });
    if (found < 0) throw new Error(`no ${word}`);
    return { from: found, to: found + word.length };
  };
  return {
    at,
    handle,
    view,
    say: (text: string) => {
      act(() => {
        handle().insertDictated(text);
      });
    },
    type: (word: string, text: string) => {
      act(() => {
        const { from, to } = at(word);
        editor.view.dispatch(editor.state.tr.insertText(text, from, to));
      });
    },
    run: (f: (e: Editor) => void) => {
      act(() => {
        f(editor);
      });
    },
    set: (text: string) => {
      view.rerender(field(text));
    },
    text: () => onChange.mock.lastCall?.[0] ?? "",
  };
}

it("follows a word through typing before it, a line break in it, undo and redo", () => {
  const p = prompt("Hi there");
  p.say("Ask Kovalchik.\nThen wait.");
  p.type("there", "all of you");
  p.type("Kovalchik", "Kowalczyk");
  p.run((e) => e.commands.undo());
  p.run((e) => e.commands.redo());
  expect(p.handle().takeCorrections()).toEqual([{ written: " Ask Kovalchik.\nThen wait.", edited: " Ask Kowalczyk.\nThen wait." }]);
  expect(p.handle().takeCorrections()).toEqual([]);
});

it("undone, a correction is none", () => {
  const p = prompt();
  p.say("Ask Kovalchik.");
  p.type("Kovalchik", "Kowalczyk");
  p.run((e) => e.commands.undo());
  expect(p.handle().takeCorrections()).toEqual([]);
});

it("a tag, a slash command and a dropped path in a dictated text are not the user's words", () => {
  const p = prompt();
  p.say("Look at the pollar and compact and the file now.");
  act(() => {
    p.handle().insertTag(p.at("the pollar"), { tagKind: "file", projectId: "repo", path: "poller.go" });
  });
  act(() => {
    p.handle().insertText(p.at("compact"), "/compact");
  });
  act(() => {
    p.handle().focus();
  });
  p.run((e) => e.commands.setTextSelection(p.at("the file")));
  act(() => {
    p.handle().insertPlain("/tmp/a.txt");
  });
  expect(p.handle().takeCorrections().map((c) => c.edited)).toEqual(["Look at \uFFFC and \uFFFC and \uFFFC now."]);
});

it("a text from outside has nothing dictated in it", () => {
  const p = prompt();
  p.say("Ask Kovalchik.");
  p.set("Ask Kowalczyk.");
  p.type("Kowalczyk", "Kowalska");
  expect(p.handle().takeCorrections()).toEqual([]);
});

it("a prompt that comes back knows what was dictated in it", () => {
  const p = prompt();
  p.say("Ask Kovalchik.");
  const text = p.text();
  p.view.unmount();
  const again = prompt(text);
  again.type("Kovalchik", "Kowalczyk");
  expect(again.handle().takeCorrections()).toEqual([{ written: "Ask Kovalchik.", edited: "Ask Kowalczyk." }]);
});
