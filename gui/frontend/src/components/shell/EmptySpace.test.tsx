import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestPaneFocus, resetShellView } from "@/stores/shellView";
import { useUiStore } from "@/stores/ui";
import { EmptySpace } from "./EmptySpace";

// The composer draws nothing here: what is under test is who asks it for the keyboard.
vi.mock("@/components/compose/Composer", () => ({ Composer: () => null }));

afterEach(() => {
  cleanup();
  resetShellView();
  for (const el of document.querySelectorAll("[data-k]")) el.remove();
});

const asked = () => useUiStore.getState().composerFocusSeq;

describe("a space with no pane", () => {
  it("takes a request for its focused pane (\"\") into its composer, once", () => {
    render(<EmptySpace />);
    const before = asked();
    act(() => { requestPaneFocus(""); });
    expect(asked()).toBe(before + 1);
    act(() => { requestPaneFocus("p-1"); });
    expect(asked()).toBe(before + 1);
  });

  it("leaves the keyboard in a dialog that opened after the request", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.dataset.state = "open";
    dialog.dataset.k = "";
    dialog.innerHTML = "<input />";
    document.body.append(dialog);
    dialog.querySelector("input")?.focus();
    render(<EmptySpace />);
    const before = asked();
    act(() => { requestPaneFocus(""); });
    expect(asked()).toBe(before);
  });
});
