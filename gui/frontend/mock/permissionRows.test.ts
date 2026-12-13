import { expect, it } from "vitest";
import groups from "./gen/artifact-groups.json";
import { permissionRows } from "../src/components/permissions/permissions";

it("orders every artifact grant the same way for both prompts without changing the request", () => {
  const rows = permissionRows(groups);
  expect(rows.map(row => row.title)).toEqual([
    "Merge or revert pull requests", "Review pull requests", "Organize threads",
    "Open pull request task dialogs", "Receive updates in the background",
    "View pull requests", "View threads", "View projects", "View app settings and activity",
  ]);
  expect(permissionRows(groups.map(g => g.description).reverse())).toEqual(rows);
  expect(groups[0]?.name).toBe("pr.read");
});

it("puts full control before unfamiliar and mixed grants, preserving every command and source", () => {
  const rows = permissionRows([
    "read events: gh, threads",
    "run Code Foundry commands: thread.send, view.open.*, action.**",
    "new permission",
    "full control of Code Foundry, including managing other plugins and deleting their secrets (it gets the daemon's endpoint and token)",
  ]);
  expect(rows.map(row => row.title)).toEqual([
    "Full control of Code Foundry", "Additional permission", "Run Code Foundry commands", "Receive event updates",
  ]);
  expect(rows[2]?.code).toBe("thread.send, view.open.*, action.**");
  expect(rows[3]?.code).toBe("gh, threads");
});

it("does not substitute familiar copy when a permission changes", () => {
  const changed = { name: "pr.read", description: "read and export all pull requests" };
  expect(permissionRows([changed])[0]).toMatchObject({ title: changed.name, detail: changed.description });
});
