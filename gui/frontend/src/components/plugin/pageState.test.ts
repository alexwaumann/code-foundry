import { beforeEach, expect, it, vi } from "vitest";
import { pagePreferences } from "@/api/plugin";
import { useLayoutStore, type TabEntry } from "@/stores/layout";
import { rememberTab, savePreferences, tabState, viewPreferences } from "./pageState";

vi.mock("@/api/plugin", () => ({ pagePreferences: vi.fn() }));

const open = (...ids: string[]) => {
  useLayoutStore.setState({ tabs: Object.fromEntries(ids.map((id) => [id, { id, kind: "file", params: { path: "/w/a.ts" } } as unknown as TabEntry])) });
};

beforeEach(() => { open(); });

it("keeps what a tab remembers by its layout id, a File tab's too, until it closes", () => {
  open("t-1", "t-2");
  rememberTab("t-1", "page-1", { other: true });
  open("t-1");
  expect(tabState("page-1")).toMatchObject({ other: true });
  open("t-3");
  expect(tabState("page-1")).toBeUndefined();
});

it("takes a page's state from its view while no write of it can be missing there", async () => {
  const id = "binding-view";
  expect(viewPreferences(id, undefined)).toBeUndefined();
  const before = performance.now();
  expect(viewPreferences(id, { state: '{"order":[1]}', shared: "", since: before })).toEqual({ state: { order: [1] } });
  expect(viewPreferences(id, { state: "", shared: "", since: before })).toEqual({ state: null });
  // Handed in as the page was dropped, and on its way: it wins, as over Store's answer.
  let done!: () => void;
  vi.mocked(pagePreferences).mockReturnValueOnce(new Promise((resolve) => { done = () => { resolve({ state: "", shared: "" }); }; }));
  const saved = savePreferences("demo/main/global", id, '{"order":[2,1]}');
  expect(viewPreferences(id, { state: '{"order":[1]}', shared: "", since: before })).toEqual({ state: { order: [2, 1] } });
  // Once it is in, a view of a stream that opened before may have been read before it: Store is asked.
  done();
  await saved;
  expect(viewPreferences(id, { state: '{"order":[1]}', shared: "", since: before })).toBeUndefined();
  // A stream that opened after it has it.
  expect(viewPreferences(id, { state: '{"order":[2,1]}', shared: "", since: performance.now() })).toEqual({ state: { order: [2, 1] } });
});

it("takes a binding that no longer has its own write time for written as late as the newest one dropped", async () => {
  vi.mocked(pagePreferences).mockResolvedValue({ state: "", shared: "" });
  const before = performance.now();
  // One more binding than are remembered: the first one's time is dropped.
  for (let i = 0; i <= 256; i++) await savePreferences("demo/main/global", `evicted-${String(i)}`, "{}");
  expect(viewPreferences("evicted-0", { state: '{"order":[1]}', shared: "", since: before })).toBeUndefined();
  expect(viewPreferences("evicted-0", { state: '{"order":[1]}', shared: "", since: performance.now() })).toEqual({ state: { order: [1] } });
});
