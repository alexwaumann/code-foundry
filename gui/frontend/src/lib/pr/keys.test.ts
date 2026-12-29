// @vitest-environment node
import { describe, expect, it } from "vitest";
import { composerKeyAction } from "./keys";

describe("composerKeyAction, cmd-enter (a window's prompt)", () => {
  it.each([
    [{ key: "Enter", shiftKey: false, metaKey: true }, "send"],
    [{ key: "Enter", shiftKey: false }, null],
    [{ key: "Enter", shiftKey: true }, null],
    [{ key: "Enter", shiftKey: true, metaKey: true }, null],
    [{ key: "Enter", shiftKey: false, metaKey: true, ctrlKey: true }, null],
    [{ key: "Enter", shiftKey: false, metaKey: true, altKey: true }, null],
    [{ key: "Enter", shiftKey: false, metaKey: true, isComposing: true }, null],
    [{ key: "Enter", shiftKey: false, metaKey: true, keyCode: 229 }, null],
    [{ key: "Escape", shiftKey: false }, "cancel"],
    [{ key: "Escape", shiftKey: false, isComposing: true }, null],
    [{ key: "a", shiftKey: false, metaKey: true }, null],
  ] as const)("%j → %s", (e, want) => {
    expect(composerKeyAction(e, "cmd-enter")).toBe(want);
  });
});
