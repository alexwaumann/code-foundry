import { fromBinary, toBinary } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";
import { LayoutEdge, LayoutOpSchema } from "@/gen/codefoundry/v1/layout_pb";
import { opFromProto } from "../../mock/layout";
import { toLayoutOpMessage } from "./layout";

describe("ops as the daemon reads them", () => {
  const roundTrip = (op: Parameters<typeof toLayoutOpMessage>[0]) => fromBinary(LayoutOpSchema, toBinary(LayoutOpSchema, toLayoutOpMessage(op))).op;

  it("names each op's case and carries its fields", () => {
    expect(roundTrip({ op: "focus_tab", tab: "t-1" })).toMatchObject({ case: "focusTab", value: { tabId: "t-1" } });
    expect(roundTrip({ op: "split_pane", pane: "p-1", edge: "bottom", tab: { kind: "terminal", thread: "th", params: { terminal: "x" } }, frac: 0.3 })).toMatchObject({
      case: "splitPane",
      value: { paneId: "p-1", edge: LayoutEdge.BOTTOM, frac: 0.3, tab: { kind: "terminal", threadId: "th", params: { terminal: "x" } } },
    });
    expect(roundTrip({ op: "new_space", switch: true })).toMatchObject({ case: "newSpace", value: { name: "", makeCurrent: true } });
    expect(roundTrip({ op: "keep_tab", thread: "th" })).toMatchObject({ case: "keepTab", value: { tabId: "", threadId: "th" } });
  });

  it("keeps an index of 0 and leaves an absent one unset", () => {
    const at0 = roundTrip({ op: "add_tab", tab: { kind: "prs" }, index: 0 });
    const none = roundTrip({ op: "add_tab", tab: { kind: "prs" } });
    expect(at0.case === "addTab" && at0.value.index).toBe(0);
    expect(none.case === "addTab" && none.value.index).toBeUndefined();
  });

  it("are read by the mock daemon as the op they name", () => {
    const sent: Parameters<typeof toLayoutOpMessage>[0][] = [
      { op: "add_tab", pane: "p-1", tab: { kind: "prs" }, index: 1, focus: true },
      { op: "split_pane", pane: "p-1", edge: "right", tab: { kind: "file", thread: "s-1", params: { path: "/a" } }, frac: 0.3 },
      { op: "move_tab", tab: "t-1", pane: "p-2", edge: "bottom" },
      { op: "set_tab_params", tab: "t-1", params: { path: "/b" }, title: "b" },
      { op: "new_space", name: "Review", switch: true },
      { op: "set_sizes", split: "s-1", sizes: [0.3, 0.7] },
      { op: "new_thread", pane: "p-1", params: { project: "pj" }, focus: true },
      { op: "start_draft", tab: "t-1", draft: "d-mine", label: "Fix it" },
      { op: "open_draft", draft: "d-mine", focus: true },
      { op: "open_thread", thread: "s-1", compose: "t-1", focus: true },
      { op: "open_surface", tab: { kind: "prs" }, space: "sp-b" },
      { op: "keep_tab", tab: "t-1" },
    ];
    for (const op of sent) {
      const msg = fromBinary(LayoutOpSchema, toBinary(LayoutOpSchema, toLayoutOpMessage(op)));
      const back = opFromProto(msg);
      expect(Object.fromEntries(Object.entries(back).filter(([, v]) => v !== "" && v !== undefined && v !== false && v !== 0))).toEqual(
        // The daemon reads an open from a window as the user's (internal/api layout_ops_thread.go).
        { ...Object.fromEntries(Object.entries(op).map(([k, v]) => [k, k === "tab" && typeof v === "object" ? { id: "", ...v } : v])), ...(op.op === "open_surface" ? { user: true } : {}) },
      );
    }
  });
});
