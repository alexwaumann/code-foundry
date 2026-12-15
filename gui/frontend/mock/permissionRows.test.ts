import { expect, it } from "vitest";
import groups from "./gen/artifact-groups.json";
import { permissionRows } from "../src/components/permissions/permissions";

it("orders every artifact grant without changing the request", () => {
  const rows = permissionRows(groups);
  expect(rows.map(row => row.title)).toEqual([
    "Merge or revert pull requests", "Review pull requests", "Organize threads",
    "Open pull request task dialogs", "Receive updates in the background",
    "View pull requests", "View threads", "View projects", "View app settings and activity",
  ]);
  expect(groups[0]?.name).toBe("pr.read");
});

it("does not substitute familiar copy when a permission changes", () => {
  const changed = { name: "pr.read", description: "read and export all pull requests" };
  expect(permissionRows([changed])[0]).toMatchObject({ title: changed.name, detail: changed.description });
});
