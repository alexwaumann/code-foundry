import { describe, expect, it, vi } from "vitest";
import { focusCiteTarget, getTimeline, insertCite, insertTagInto, registerCiteTarget, registerTimeline, type CiteTarget, type TimelineHandle } from "./cite";

/** A composer's target and its spies. */
function target() {
  const insert = vi.fn();
  const insertTag = vi.fn();
  const focus = vi.fn();
  const t: CiteTarget = { insert, insertTag, focus };
  return { t, insert, insertTag, focus };
}
const handle = (): TimelineHandle => ({
  scroller: document.createElement("div"),
  showRow: () => true,
  unpin: () => {},
  rowKeys: () => [],
  rowStart: () => 0,
  topRow: () => 0,
});

describe("two views of one thread (a pane and an inline thread)", () => {
  it("cite targets: the newest answers, and closing it hands back to the one still mounted", () => {
    const key = "thread:s-1";
    const pane = target();
    const popup = target();
    const dropPane = registerCiteTarget(key, pane.t);
    const dropPopup = registerCiteTarget(key, popup.t);

    expect(insertCite(key, "c1")).toBe(true);
    expect(popup.insert).toHaveBeenCalledWith("c1");
    expect(pane.insert).not.toHaveBeenCalled();

    dropPopup();
    expect(insertCite(key, "c2")).toBe(true);
    expect(pane.insert).toHaveBeenCalledWith("c2");
    insertTagInto(key, { tagKind: "file", projectId: "p", path: "a.go" });
    expect(pane.insertTag).toHaveBeenCalledOnce();
    focusCiteTarget(key);
    expect(pane.focus).toHaveBeenCalledOnce();

    dropPopup();
    expect(insertCite(key, "c3")).toBe(true);

    dropPane();
    expect(insertCite(key, "c4")).toBe(false);
    expect(insertTagInto(key, { tagKind: "file", projectId: "p", path: "a.go" })).toBe(false);
  });

  it("cite targets: dropping the older first leaves the newer answering", () => {
    const key = "thread:s-2";
    const a = target();
    const b = target();
    const dropA = registerCiteTarget(key, a.t);
    const dropB = registerCiteTarget(key, b.t);
    dropA();
    insertCite(key, "c1");
    expect(b.insert).toHaveBeenCalledWith("c1");
    dropB();
    expect(insertCite(key, "c2")).toBe(false);
  });

  it("cite targets: one target registered twice is removed one registration at a time", () => {
    const key = "thread:s-3";
    const t = target();
    const first = registerCiteTarget(key, t.t);
    const second = registerCiteTarget(key, t.t);
    second();
    second();
    expect(insertCite(key, "c1")).toBe(true);
    first();
    expect(insertCite(key, "c2")).toBe(false);
  });

  it("timelines: the newest answers, and closing it hands back to the one still mounted", () => {
    const pane = handle();
    const popup = handle();
    const dropPane = registerTimeline("s-1", pane);
    const dropPopup = registerTimeline("s-1", popup);
    expect(getTimeline("s-1")).toBe(popup);
    dropPopup();
    expect(getTimeline("s-1")).toBe(pane);
    dropPopup();
    expect(getTimeline("s-1")).toBe(pane);
    dropPane();
    expect(getTimeline("s-1")).toBeUndefined();
  });
});
