// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickerData, RecentDictation } from "@/api/picker";

const host = vi.hoisted(() => ({ closePicker: vi.fn(), copyDictation: vi.fn(() => Promise.resolve(true)), pasteDictation: vi.fn(), pickerDrawn: vi.fn() }));
vi.mock("@/api/picker", () => host);

const { Picker } = await import("./Picker");

const d = (id: number, text: string, over: Partial<RecentDictation> = {}): RecentDictation => ({ id, text, atMs: Date.now(), seconds: 9, app: "Slack", fate: "pasted", ...over });
const items = [d(3, "Can you take a look\nwhen you get a minute?"), d(2, "Run it with the detector on.", { app: "Code Foundry" }), d(1, "The numbers for October are in.", { app: "Mail", fate: "copied" })];
const data = (over: Partial<PickerData> = {}): PickerData => ({ round: 1, chord: "alt+shift+v", items, ...over });

const search = () => screen.getByRole("combobox");
const rows = () => screen.queryAllByRole("option");
const selected = () => rows().find((r) => r.getAttribute("aria-selected") === "true")?.id;
const detail = () => screen.getByTestId("dictation-detail").textContent;
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key: k, ...init });

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the picker of recent dictations", () => {
  it("opens on the newest, with its whole text, the keyboard in the search, and tells the host", () => {
    render(<Picker data={data()} />);
    expect(rows()).toHaveLength(3);
    expect(selected()).toBe("dictation-3");
    expect(rows()[0]?.textContent).toBe("Can you take a look when you get a minute?Slack · just now");
    expect(detail()).toBe("Can you take a look\nwhen you get a minute?Slack · 9s of speech");
    expect(document.activeElement).toBe(search());
    expect(search().getAttribute("aria-activedescendant")).toBe("dictation-3");
    expect(screen.getByText("⌥⇧V")).toBeTruthy();
    expect(host.pickerDrawn).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("↑↓ choose and Return pastes", () => {
    render(<Picker data={data()} />);
    key("ArrowDown");
    key("ArrowDown");
    key("ArrowDown");
    expect(selected()).toBe("dictation-1");
    expect(detail()).toContain("Left on the clipboard · Mail");
    key("ArrowUp");
    key("Enter");
    expect(host.pasteDictation).toHaveBeenCalledExactlyOnceWith(2);
  });

  it("a click chooses and a double click pastes", () => {
    render(<Picker data={data()} />);
    const row = rows()[1];
    if (!row) throw new Error("no row");
    fireEvent.click(row);
    expect(selected()).toBe("dictation-2");
    expect(host.pasteDictation).not.toHaveBeenCalled();
    fireEvent.doubleClick(row);
    expect(host.pasteDictation).toHaveBeenCalledExactlyOnceWith(2);
  });

  it("searches the words and the app, and Return pastes the first it finds", () => {
    render(<Picker data={data()} />);
    fireEvent.change(search(), { target: { value: "october mail" } });
    expect(rows().map((r) => r.id)).toEqual(["dictation-1"]);
    key("Enter");
    expect(host.pasteDictation).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("no match: says so, and there is nothing to paste or copy", () => {
    render(<Picker data={data()} />);
    fireEvent.change(search(), { target: { value: "lighthouse" } });
    expect(screen.getByText("None of the last 3 dictations has “lighthouse”.")).toBeTruthy();
    expect(screen.queryByText("paste")).toBeNull();
    key("Enter");
    key("c", { metaKey: true });
    expect(host.pasteDictation).not.toHaveBeenCalled();
    expect(host.copyDictation).not.toHaveBeenCalled();
  });

  it("⌘C copies and says so for a moment; with text selected it is the system's", async () => {
    vi.useFakeTimers();
    try {
      render(<Picker data={data()} />);
      await act(async () => {
        key("c", { metaKey: true });
        await Promise.resolve();
      });
      expect(host.copyDictation).toHaveBeenCalledExactlyOnceWith(3);
      expect(screen.getByText("copied")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(1_500);
      });
      expect(screen.queryByText("copied")).toBeNull();
      const field = search() as HTMLInputElement;
      fireEvent.change(field, { target: { value: "look" } });
      field.select();
      expect(key("c", { metaKey: true })).toBe(true); // not prevented
      expect(host.copyDictation).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a copy the clipboard refused is not said to have worked", async () => {
    host.copyDictation.mockResolvedValueOnce(false);
    render(<Picker data={data()} />);
    await act(async () => {
      key("c", { metaKey: true });
      await Promise.resolve();
    });
    expect(screen.queryByText("copied")).toBeNull();
  });

  it("Escape and a click beside the panel close it, one inside does not", () => {
    render(<Picker data={data()} />);
    fireEvent.mouseDown(screen.getByTestId("dictation-detail"));
    expect(host.closePicker).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByTestId("picker-margin"));
    expect(host.closePicker).toHaveBeenCalledTimes(1);
    key("Escape");
    expect(host.closePicker).toHaveBeenCalledTimes(2);
  });

  it("the chord still held writes nothing in the search", () => {
    render(<Picker data={data()} />);
    expect(key("◊", { altKey: true, shiftKey: true, repeat: true })).toBe(false);
    expect(key("a")).toBe(true);
    expect(key("a", { repeat: true })).toBe(true);
  });

  it("an input method keeps its keys", () => {
    render(<Picker data={data()} />);
    key("Enter", { isComposing: true });
    expect(host.pasteDictation).not.toHaveBeenCalled();
  });

  it("a dictation that lands while it is open joins the list and moves nothing", () => {
    const { rerender } = render(<Picker data={data()} />);
    key("ArrowDown");
    fireEvent.change(search(), { target: { value: "the" } });
    rerender(<Picker data={data({ items: [d(4, "And the new one."), ...items] })} />);
    expect(rows().map((r) => r.id)).toEqual(["dictation-4", "dictation-2", "dictation-1"]);
    expect(selected()).toBe("dictation-2");
  });

  it("starts over the next time it opens, and holds no words in between", () => {
    const { rerender, container } = render(<Picker data={data()} />);
    fireEvent.change(search(), { target: { value: "detector" } });
    rerender(<Picker data={null} />);
    expect(container.textContent).toBe("");
    rerender(<Picker data={data({ round: 2 })} />);
    expect((search() as HTMLInputElement).value).toBe("");
    expect(selected()).toBe("dictation-3");
    expect(host.pickerDrawn).toHaveBeenLastCalledWith(2);
  });

  it("empty: says what will be here", () => {
    render(<Picker data={data({ items: [], chord: "" })} />);
    expect(screen.getByText("Nothing dictated yet")).toBeTruthy();
    expect(screen.queryByRole("listbox")).toBeNull();
    key("Enter");
    key("Escape");
    expect(host.pasteDictation).not.toHaveBeenCalled();
    expect(host.closePicker).toHaveBeenCalledOnce();
  });
});
