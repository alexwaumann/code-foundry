import { beforeEach, describe, expect, it, vi } from "vitest";

const listCommands = vi.hoisted(() => vi.fn(() => Promise.resolve([])));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), listCommands }));
vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));

const { applyLayoutOp } = await import("@/api/layout");
const { layoutSettled, resetFakeLayout, threadSeed } = await import("@/test/fakeLayout");
const { tabPlace } = await import("@/shell/host");
const { useLayoutStore } = await import("./layout");
const { openPullRequestLink } = await import("@/components/markdown/prLinks");
const { openPullRequestInPanel } = await import("./prPanel");

beforeEach(async () => {
  await resetFakeLayout(threadSeed("a"));
});

/** Opens a pull request in thread a's tabs and waits for the layout to have it. */
async function openIn(ref: { slug: string; number: number }, target = "thread:a"): Promise<void> {
  openPullRequestInPanel(ref, target);
  await layoutSettled();
}

describe("one tab for a pull request, however its slug is spelled", () => {
  const tabs = () => tabPlace("thread:a").tabs;
  /** #5's one tab. (Which spelling it keeps: the skipped test below.) */
  const shown = () => {
    const open = tabs().filter((t) => t.params.number === "5");
    expect(open).toHaveLength(1);
    return open[0]?.id;
  };

  it("the tab keeps the slug it was opened with, and another spelling focuses its pane", async () => {
    await openIn({ slug: "Acme/Repo", number: 5 });
    await openIn({ slug: "acme/repo", number: 6 });
    const held = tabs().find((t) => t.params.number === "5")?.id ?? "";
    await applyLayoutOp({ op: "move_tab", tab: held, pane: useLayoutStore.getState().tabs[held]?.paneId ?? "", edge: "bottom" });
    await layoutSettled();
    await openIn({ slug: "acme/repo", number: 5 });
    expect(tabs().find((t) => t.id === held)?.params.slug).toBe("Acme/Repo");
    const place = tabPlace("thread:a");
    expect(place.focused).toBe(place.groups.findIndex((g) => g.tabs.some((t) => t.id === held)));
  });

  it.each([
    ["a mixed-case tab, then lower case", "Acme/Repo", "acme/repo"],
    ["a lower-case tab, then mixed case", "acme/repo", "Acme/Repo"],
    ["two other spellings", "ACME/repo", "acme/REPO"],
  ])("%s: it switches to the first", async (_name, first, second) => {
    await openIn({ slug: first, number: 5 });
    await openIn({ slug: "acme/repo", number: 6 });
    await openIn({ slug: second, number: 5 });
    expect(tabs()).toHaveLength(2);
    expect(tabPlace("thread:a").groups[0]?.active?.id).toBe(shown());
  });

  it("a link in another case lands on the tab", async () => {
    await openIn({ slug: "Acme/Repo", number: 5 });
    expect(openPullRequestLink("thread:a")("https://github.com/acme/repo/pull/5")).toBe(true);
    await layoutSettled();
    expect(tabs()).toHaveLength(1);
    shown();
  });

  it("with the tab in another pane, opening it again switches to that pane's tab", async () => {
    await openIn({ slug: "acme/repo", number: 5 });
    await openIn({ slug: "acme/repo", number: 6 });
    const held = tabs().find((t) => t.params.number === "5")?.id ?? "";
    // #5 to a pane of its own, below; #6 shows.
    await applyLayoutOp({ op: "move_tab", tab: held, pane: useLayoutStore.getState().tabs[held]?.paneId ?? "", edge: "bottom" });
    await applyLayoutOp({ op: "focus_tab", tab: tabs().find((t) => t.params.number === "6")?.id ?? "" });
    await layoutSettled();
    expect(tabPlace("thread:a").groups).toHaveLength(2);
    await openIn({ slug: "acme/repo", number: 5 });
    const place = tabPlace("thread:a");
    const at = place.groups.findIndex((g) => g.tabs.some((t) => t.id === held));
    expect(place.groups[at]?.tabs).toHaveLength(1);
    expect(place.groups[at]?.active?.id).toBe(shown());
    expect(place.focused).toBe(at);
  });
});
