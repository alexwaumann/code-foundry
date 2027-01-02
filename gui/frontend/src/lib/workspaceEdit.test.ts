import { describe, expect, it } from "vitest";
import type { WorkspaceView } from "@/api/workspace";
import { noEdits, planWorkspaceEdit, type WorkspaceEdits } from "./workspaceEdit";

const ws = (members: string[], o: Partial<WorkspaceView> = {}): WorkspaceView => ({
  id: "w-1",
  name: "shop",
  branch: "",
  members: members.map((projectId) => ({ projectId, worktreePath: "" })),
  createdAtMs: null,
  ...o,
});
const registered = ["a", "b", "c", "d"];
const edits = (e: Partial<WorkspaceEdits>): WorkspaceEdits => ({ ...noEdits, ...e });

describe("planWorkspaceEdit", () => {
  const cases: { name: string; w: WorkspaceView; e: WorkspaceEdits; args: Record<string, string>; start?: string; members?: string[]; blocked?: boolean }[] = [
    { name: "nothing changed", w: ws(["a", "b"], { defaultPrimary: "a" }), e: noEdits, args: {}, start: "a" },
    { name: "a name typed back to what it was", w: ws(["a"]), e: edits({ name: " shop " }), args: {} },
    { name: "a rename", w: ws(["a"]), e: edits({ name: " store " }), args: { name: "store" } },
    { name: "a project checked", w: ws(["a"]), e: edits({ added: ["c"] }), args: { "add-project": "c" }, members: ["a", "c"] },
    // Added elsewhere while the dialog was open: not sent again.
    { name: "a project already added elsewhere", w: ws(["a", "c"]), e: edits({ added: ["c"] }), args: {}, members: ["a", "c"] },
    // Removed elsewhere: it drops out, and is not sent.
    { name: "a project removed from the app", w: ws(["a"]), e: edits({ added: ["z"] }), args: {}, members: ["a"] },
    { name: "a project already taken out elsewhere", w: ws(["a"]), e: edits({ removed: ["b"] }), args: {}, members: ["a"] },
    // The start taken out, untouched: what the daemon falls back to, and no primary sent.
    { name: "the start unchecked, no folder of its own", w: ws(["a", "b", "c"], { defaultPrimary: "a" }), e: edits({ removed: ["a"] }), args: { "remove-project": "a" }, start: "b" },
    { name: "the start unchecked, a rooted workspace", w: ws(["a", "b"], { defaultPrimary: "a", rootPath: "/r" }), e: edits({ removed: ["a"] }), args: { "remove-project": "a" }, start: "workspace" },
    { name: "the start unchecked, another picked", w: ws(["a", "b", "c"], { defaultPrimary: "a" }), e: edits({ removed: ["a"], start: "c" }), args: { "remove-project": "a", primary: "c" }, start: "c" },
    // Picked, then unchecked: the pick no longer holds.
    { name: "a picked start then unchecked", w: ws(["a", "b"], { defaultPrimary: "a" }), e: edits({ removed: ["b"], start: "b" }), args: { "remove-project": "b" }, start: "a" },
    { name: "the folder picked", w: ws(["a"], { defaultPrimary: "a" }), e: edits({ start: "workspace" }), args: { primary: "workspace" }, start: "workspace" },
    { name: "the start picked as it is", w: ws(["a"], { defaultPrimary: "workspace" }), e: edits({ start: "workspace" }), args: {} },
    { name: "a new project picked as the start", w: ws(["a"], { defaultPrimary: "a" }), e: edits({ added: ["d"], start: "d" }), args: { "add-project": "d", primary: "d" }, start: "d" },
    { name: "every project unchecked", w: ws(["a"]), e: edits({ removed: ["a"] }), args: { "remove-project": "a" }, blocked: true },
    { name: "every project unchecked, a rooted workspace", w: ws(["a"], { rootPath: "/r" }), e: edits({ removed: ["a"] }), args: { "remove-project": "a" }, blocked: false },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const plan = planWorkspaceEdit(c.w, c.e, registered);
      expect(plan.args).toEqual(c.args);
      if (c.start !== undefined) expect(plan.start).toBe(c.start);
      if (c.members !== undefined) expect(plan.members).toEqual(c.members);
      if (c.blocked !== undefined) expect(plan.blocked !== "").toBe(c.blocked);
    });
  }
});
