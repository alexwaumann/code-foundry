import { beforeEach, expect, it, vi } from "vitest";
import { useLayoutStore, type TabEntry } from "@/stores/layout";
import { rememberTab, tabState } from "./pageState";

vi.mock("@/api/plugin", () => ({ pagePreferences: vi.fn() }));

const open = (...ids: string[]) => {
  useLayoutStore.setState({ tabs: Object.fromEntries(ids.map((id) => [id, { id, kind: "file", params: { path: "/w/a.ts" } } as unknown as TabEntry])) });
};

beforeEach(() => { open(); });

it("keeps what a tab remembers by its layout id, a File tab's too, until it closes", () => {
  open("t-1", "t-2");
  rememberTab("t-1", "page-1", { standard: true });
  open("t-1");
  expect(tabState("page-1")).toMatchObject({ standard: true });
  open("t-3");
  expect(tabState("page-1")).toBeUndefined();
});
