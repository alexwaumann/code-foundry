import { beforeEach, expect, it, vi } from "vitest";
import { pagePreferences } from "@/api/plugin";
import { notify } from "@/lib/notify";
import { loadPreferences } from "./pageState";
import { changeShared, readingShared, SHARED_MAX_BYTES, sharedBytes, sharedValuesOf } from "./sharedPreferences";
import { copyViewPreferences, DONE_KEY, viewCopies } from "./viewCopies";

vi.mock("@/api/plugin", () => ({ pagePreferences: vi.fn() }));
vi.mock("@/lib/notify", () => ({ notify: vi.fn() }));

const METHODS = "code-foundry.mergeMethods";
const RECENTS = "code-foundry.reviewerRecents";
const methods = { state: { bySlug: { "acme/api": "squash", "acme/web": "rebase", "acme/odd": "fast-forward" } }, version: 1 };
const recents = {
  state: { bySlug: { "acme/api": [{ login: "ada", name: "Ada L", avatarUrl: "https://a/1", kind: "user" }, { login: "acme/core", name: "", avatarUrl: "", kind: "team" }, { login: "", kind: "user" }] } },
  version: 1,
};

/** The page drawn, on a surface of its own per test: the shared values live as long as the window. */
let n = 0;
let page = "";
let saves: unknown[] = [];
let fail = false;

beforeEach(() => {
  n += 1;
  saves = [];
  fail = false;
  localStorage.clear();
  localStorage.setItem(METHODS, JSON.stringify(methods));
  localStorage.setItem(RECENTS, JSON.stringify(recents));
  vi.mocked(notify).mockReset();
  vi.mocked(pagePreferences).mockReset().mockImplementation((_instance, _id, change) => {
    if (fail) return Promise.reject(new Error("daemon away"));
    saves.push(JSON.parse(change?.shared ?? "null"));
    return Promise.resolve({ state: "", shared: "" });
  });
});

/** The rows of a built-in with its surface for this test's own: the pull request views' unless said. */
const rows = (of = "pull-requests/") => viewCopies.filter((row) => row.to.startsWith(of)).map((row) => ({ ...row, to: page.split("/", 2).join("/") }));
const drawn = async (shared = "") => {
  readingShared(page)(shared);
  await copyViewPreferences(page, "id-1", rows());
};

it("adds the window's merge methods and recent reviewers to the built-in's shared values, in its shapes", async () => {
  page = `pull-requests/detail${String(n)}/pr:acme/api#1`;
  await drawn();
  expect(sharedValuesOf(page)).toEqual({
    "method:acme/api": "squash",
    "method:acme/web": "rebase",
    "reviewers:acme/api": [{ login: "ada", kind: "user", name: "Ada L" }, { login: "acme/core", kind: "team" }],
  });
  expect(saves).toHaveLength(2);
});

it("adds the File tab's wrap, split, looks and playback to the File Viewer's shared values, in its shapes", async () => {
  localStorage.setItem("code-foundry.codeView", JSON.stringify({ state: { diffStyle: "split", wrap: true, preview: { markdown: "source", ansi: "source", csv: "table", image: "source" } }, version: 1 }));
  localStorage.setItem("code-foundry.mediaPlayer", JSON.stringify({ state: { volume: 0.4, muted: true, rate: 1.5 }, version: 1 }));
  page = `file-viewer/file${String(n)}/file:/w/a.md`;
  readingShared(page)("");
  await copyViewPreferences(page, "id-1", rows("file-viewer/"));
  expect(sharedValuesOf(page)).toEqual({ wrap: true, split: true, source: { markdown: true, output: true, terminal: true }, playback: { volume: 0.4, muted: true, rate: 1.5 } });
});

it("leaves out what the File tab kept that the File Viewer has no such value for", async () => {
  localStorage.setItem("code-foundry.codeView", JSON.stringify({ state: { diffStyle: "both", wrap: "yes", preview: { html: "source", pdf: "pages" } }, version: 1 }));
  localStorage.setItem("code-foundry.mediaPlayer", JSON.stringify({ state: { volume: 7, muted: 1, rate: 3 }, version: 1 }));
  page = `file-viewer/odd${String(n)}/file:/w/a.md`;
  readingShared(page)("");
  await copyViewPreferences(page, "id-1", rows("file-viewer/"));
  expect(sharedValuesOf(page)).toEqual({});
  expect(saves).toEqual([]);
});

it("runs once for each row: a second page of the built-in, or the next start, copies nothing", async () => {
  page = `pull-requests/once${String(n)}/pr:acme/api#1`;
  await drawn();
  expect(saves).toHaveLength(2);
  expect(JSON.parse(localStorage.getItem(DONE_KEY) ?? "[]")).toHaveLength(2);
  await copyViewPreferences(`pull-requests/once${String(n)}/pr:acme/web#2`, "id-2", rows());
  expect(saves).toHaveLength(2);
});

it("never overwrites what the plugin has", async () => {
  page = `pull-requests/keeps${String(n)}/pr:acme/api#1`;
  await drawn(JSON.stringify({ "method:acme/api": "merge" }));
  expect(sharedValuesOf(page)).toMatchObject({ "method:acme/api": "merge", "method:acme/web": "rebase" });
  expect(saves[0]).toEqual({ "method:acme/web": "rebase" });
});

it("leaves the old keys where they are, for an older build", async () => {
  page = `pull-requests/old${String(n)}/pr:acme/api#1`;
  await drawn();
  expect(localStorage.getItem(METHODS)).toBe(JSON.stringify(methods));
  expect(localStorage.getItem(RECENTS)).toBe(JSON.stringify(recents));
});

it("skips quietly what it cannot read, and does not try again", async () => {
  page = `pull-requests/unread${String(n)}/pr:acme/api#1`;
  localStorage.setItem(METHODS, "{not json");
  localStorage.setItem(RECENTS, JSON.stringify({ state: { bySlug: [1, 2] } }));
  await drawn();
  expect(saves).toEqual([]);
  expect(sharedValuesOf(page)).toEqual({});
  expect(notify).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem(DONE_KEY) ?? "[]")).toHaveLength(2);
});

it("counts a row done only once the daemon has stored it: one that failed goes again at the next draw", async () => {
  page = `pull-requests/stored${String(n)}/pr:acme/api#1`;
  fail = true;
  await drawn();
  expect(localStorage.getItem(DONE_KEY)).toBeNull();
  fail = false;
  await copyViewPreferences(page, "id-1", rows());
  expect(JSON.parse(localStorage.getItem(DONE_KEY) ?? "[]")).toHaveLength(2);
});

it("fills at most half of what the surface may share, so that the plugin's own writes still fit", async () => {
  page = `pull-requests/full${String(n)}/pr:acme/api#1`;
  await drawn(JSON.stringify({ big: "x".repeat(SHARED_MAX_BYTES / 2 - 60) }));
  expect(Object.keys(sharedValuesOf(page))).toEqual(["big", "method:acme/api"]);
  expect(sharedBytes(sharedValuesOf(page))).toBeLessThanOrEqual(SHARED_MAX_BYTES / 2);
  const after = await changeShared(page, "id-1", { "method:acme/new": "merge" });
  expect(after.ok).toBe(true);
});

it("gives the room to the merge methods first, then to as many reviewers as fit", async () => {
  page = `pull-requests/room${String(n)}/pr:acme/api#1`;
  const slugs = Array.from({ length: 40 }, (_, i) => `acme/repo-${String(i)}`);
  const team = Array.from({ length: 8 }, (_, i) => ({ login: `reviewer-${String(i)}`, name: `Reviewer ${String(i)}`, avatarUrl: "", kind: "user" }));
  localStorage.setItem(METHODS, JSON.stringify({ state: { bySlug: Object.fromEntries(slugs.map((s) => [s, "squash"])) }, version: 1 }));
  localStorage.setItem(RECENTS, JSON.stringify({ state: { bySlug: Object.fromEntries(slugs.map((s) => [s, team])) }, version: 1 }));
  await drawn();
  const names = Object.keys(sharedValuesOf(page));
  expect(names.filter((k) => k.startsWith("method:"))).toHaveLength(40);
  const reviewers = names.filter((k) => k.startsWith("reviewers:")).length;
  expect(reviewers).toBeGreaterThan(0);
  expect(reviewers).toBeLessThan(40);
  expect(sharedBytes(sharedValuesOf(page))).toBeLessThanOrEqual(SHARED_MAX_BYTES / 2);
});

it("copies on when localStorage is full: the row is not marked, and the next draw adds nothing twice", async () => {
  page = `pull-requests/quota${String(n)}/pr:acme/api#1`;
  const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  try {
    await drawn();
  } finally {
    setItem.mockRestore();
  }
  expect(saves).toHaveLength(2);
  expect(localStorage.getItem(DONE_KEY)).toBeNull();
  await copyViewPreferences(page, "id-1", rows());
  expect(saves).toHaveLength(2);
  expect(JSON.parse(localStorage.getItem(DONE_KEY) ?? "[]")).toHaveLength(2);
});

it("touches no other surface", async () => {
  page = `pull-requests/other${String(n)}/pr:acme/api#1`;
  readingShared(page)("");
  await copyViewPreferences(page, "id-1", viewCopies.map((row) => ({ ...row, to: "pull-requests/elsewhere" })));
  expect(saves).toEqual([]);
  expect(localStorage.getItem(DONE_KEY)).toBeNull();
});

it("starts when the built-in's page has read its preferences, with the page's binding", async () => {
  const binding = ["pull-requests/detail/pr:acme/api#7", "id-7"];
  await loadPreferences("pull-requests/detail/pr:acme/api#7", "id-7", new AbortController().signal);
  await vi.waitFor(() => { expect(JSON.parse(localStorage.getItem(DONE_KEY) ?? "[]")).toHaveLength(2); });
  // The read, then one write for each row.
  expect(vi.mocked(pagePreferences).mock.calls.map(([instance, id, change]) => [instance, id, Object.keys(change ?? {})])).toEqual([[...binding, []], [...binding, ["shared"]], [...binding, ["shared"]]]);
});
