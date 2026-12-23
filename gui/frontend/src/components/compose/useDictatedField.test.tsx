import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useDictatedField } from "./useDictatedField";

let el: HTMLInputElement;
beforeEach(() => {
  el = document.body.appendChild(document.createElement("input"));
});
afterEach(() => {
  el.remove();
});

/** A field whose owner holds its text. The hook sees `el` with that text, as React would write it. */
function mount(start = "", oneLine = false) {
  return renderHook(() => {
    const [text, setText] = useState(start);
    el.value = text;
    return { text, setText, field: useDictatedField({ current: el }, { draft: "ask", text, setText, oneLine }) };
  });
}

it("a phrase goes to the caret of a field with the keyboard, else to its end, and over a selection", () => {
  const { result } = mount("one two");
  act(() => {
    result.current.field.insert("three");
  });
  expect(result.current.text).toBe("one two three");
  el.focus();
  el.setSelectionRange(4, 7);
  act(() => {
    result.current.field.insert("2");
  });
  expect(result.current.text).toBe("one 2 three");
  expect(el.selectionStart).toBe(5);
});

it("a one-line field keeps to its caret without the keyboard, and to one line", () => {
  const { result } = mount("find in files", true);
  el.setSelectionRange(4, 4);
  act(() => {
    result.current.field.insert("the\nname");
  });
  expect(result.current.text).toBe("find the name in files");
});

it("two phrases that come before a render both land", () => {
  const { result } = mount();
  act(() => {
    result.current.field.insert("Ask Dan.");
    result.current.field.insert("Then wait.");
  });
  expect(result.current.text).toBe("Ask Dan. Then wait.");
});

it("tells a correction once, also after it closed and came back, and none of a text its owner set", () => {
  const first = mount();
  act(() => {
    first.result.current.field.insert("Ask Kovalchik.");
  });
  first.unmount();
  const { result } = mount("Ask Kovalchik.");
  act(() => {
    result.current.field.edit("Ask Kowalczyk.");
  });
  expect(result.current.field.takeCorrections()).toEqual([{ written: "Ask Kovalchik.", edited: "Ask Kowalczyk." }]);
  expect(result.current.field.takeCorrections()).toEqual([]);

  act(() => {
    result.current.field.insert("Ask Dan.");
  });
  act(() => {
    result.current.setText("Ask Dan");
  });
  act(() => {
    result.current.field.edit("Ask Don");
  });
  expect(result.current.field.takeCorrections()).toEqual([]);
});
