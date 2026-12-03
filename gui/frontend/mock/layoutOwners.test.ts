import { describe, expect, it } from "vitest";
import { applyOp, decodeState, panes, putAwayThread, seqIds, type Options, type Tab } from "./layout";

/**
 * The mock's port of linked-tab ownership (internal/layout owners.go, tested in Go;
 * docs/notes/linked-tabs-ownership.md): a linked tab closes with its thread's creators too, while
 * no owner of it stays open in the space. The mock remembers nothing, so "put away" is "closed".
 */
const diff = (id: string, thread: string): Tab => ({ id, kind: "diff", thread, params: { project: "pj", worktree: `w-${thread}` } });
const thread = (id: string, th: string): Tab => ({ id, kind: "thread", thread: th });

function twoPanes(left: Tab[], right: Tab[]) {
  return decodeState({
    v: 1,
    spaces: [
      {
        id: "sp-a",
        name: "A",
        root: { t: "split", id: "s-r", dir: "row", sizes: [0.5, 0.5], kids: [{ t: "pane", id: "p-a", tabs: left, active: left[0]?.id }, { t: "pane", id: "p-b", tabs: right, active: right[0]?.id }] },
        focus: "p-a",
      },
    ],
    current_space: "sp-a",
    default_space: "sp-a",
  });
}

const tabIds = (st: ReturnType<typeof decodeState>) => panes(st.spaces[0]?.root).flatMap((p) => (p.tabs ?? []).map((t) => t.id));
const kid: Options = { creators: { "th-c": "th-l" } };

describe("mock: linked tabs close with their owners", () => {
  it.each([
    ["the lead closes with its child's diff", [thread("t-l", "th-l")], "th-l", kid, ["t-p"]],
    ["the child's own tab open keeps it", [thread("t-l", "th-l"), thread("t-c", "th-c")], "th-l", kid, ["t-c", "t-d", "t-p"]],
    ["the lead open keeps it when the child closes", [thread("t-l", "th-l"), thread("t-c", "th-c")], "th-c", kid, ["t-l", "t-d", "t-p"]],
    ["no creator: the lead leaves the child's diff", [thread("t-l", "th-l")], "th-l", {}, ["t-d", "t-p"]],
    ["a cycle ends", [thread("t-l", "th-l")], "th-l", { creators: { "th-c": "th-l", "th-l": "th-c" } }, ["t-p"]],
  ] as const)("close_thread: %s", (_name, left, closing, opts, want) => {
    const st = twoPanes([...left], [diff("t-d", "th-c"), { id: "t-p", kind: "prs" }]);
    const { state } = applyOp(st, { op: "close_thread", thread: closing }, seqIds(), opts);
    expect(tabIds(state)).toEqual(want);
  });

  it("under Panes another thread replacing the lead closes the child's diff; the child replacing it keeps it", () => {
    const st = twoPanes([thread("t-l", "th-l")], [diff("t-d", "th-c"), { id: "t-p", kind: "prs" }]);
    const other = applyOp(st, { op: "open_thread", thread: "th-x" }, seqIds(), { ...kid, mode: "panes" }).state;
    expect(tabIds(other)).not.toContain("t-d");
    const child = applyOp(st, { op: "open_thread", thread: "th-c" }, seqIds(), { ...kid, mode: "panes" }).state;
    expect(tabIds(child)).toContain("t-d");
  });

  it("a snooze or an archive of the lead takes the child's diff", () => {
    const st = twoPanes([thread("t-l", "th-l"), { id: "t-j", kind: "projects" }], [diff("t-d", "th-c"), { id: "t-p", kind: "prs" }]);
    expect(tabIds(putAwayThread(st, "th-l", seqIds(), false, kid).state)).toEqual(["t-j", "t-p"]);
    expect(tabIds(putAwayThread(st, "th-l", seqIds(), true, kid).state)).toEqual(["t-j", "t-p"]);
    expect(tabIds(putAwayThread(st, "th-l", seqIds(), false).state)).toEqual(["t-j", "t-d", "t-p"]);
  });

  it("the next thread taking the closed one's place counts as open: a tab it owns stays", () => {
    const st = twoPanes([thread("t-l", "th-l")], [diff("t-d", "th-c"), diff("t-e", "th-l")]);
    const has = (s: ReturnType<typeof decodeState>) => ["t-d", "t-e"].filter((id) => tabIds(s).includes(id));
    // The lead closes with its child next: the child's diff stays, the lead's own goes.
    expect(has(applyOp(st, { op: "close_thread", thread: "th-l", next: "th-c" }, seqIds(), kid).state)).toEqual(["t-d"]);
    expect(has(applyOp(st, { op: "close_pane", pane: "p-a", next: "th-c" }, seqIds(), kid).state)).toEqual(["t-d"]);
    expect(has(putAwayThread(st, "th-l", seqIds(), false, kid, "th-c").state)).toEqual(["t-d"]);
    // An unrelated next owns neither.
    expect(has(applyOp(st, { op: "close_thread", thread: "th-l", next: "th-x" }, seqIds(), kid).state)).toEqual([]);
    // The child closes with its lead next: the lead owns the child's diff.
    const child = twoPanes([thread("t-c", "th-c")], [diff("t-d", "th-c"), { id: "t-p", kind: "prs" }]);
    expect(tabIds(applyOp(child, { op: "close_thread", thread: "th-c", next: "th-l" }, seqIds(), kid).state)).toContain("t-d");
    expect(tabIds(applyOp(child, { op: "close_thread", thread: "th-c" }, seqIds(), kid).state)).not.toContain("t-d");
  });
});
