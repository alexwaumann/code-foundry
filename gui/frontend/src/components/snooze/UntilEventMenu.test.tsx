import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";
import type { MenuKit } from "@/components/thread/menuKit";
import { listSetting } from "@/lib/settingList";
import { useSettingsStore } from "@/stores/settings";
import { useThreadsStore } from "@/stores/threads";
import { useViewsStore } from "@/stores/views";
import { SnoozePresetItems } from "./SnoozeMenu";
import { AppDialogOutlet } from "@/components/dialog/AppDialogOutlet";
import { openedDialogs } from "@/lib/openDialog";
import { SnoozeEventPicker, openSnoozeEventPicker } from "./openSnoozeEventPicker";

// More events lists its rows on the palette's virtualized list: jsdom lays nothing out, so every row is drawn.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (o: { count: number; estimateSize: (i: number) => number; getItemKey: (i: number) => string | number }) => {
    const items: { index: number; key: string | number; start: number; size: number; end: number }[] = [];
    let at = 0;
    for (let i = 0; i < o.count; i++) {
      const size = o.estimateSize(i);
      items.push({ index: i, key: o.getItemKey(i), start: at, size, end: at + size });
      at += size;
    }
    return { getVirtualItems: () => items, getTotalSize: () => at, measure: () => undefined, scrollToIndex: () => undefined, scrollToOffset: () => undefined };
  },
}));

const runs: { name: string; args: Record<string, string>; thread: string }[] = [];
let events = "{}";
vi.mock("@/stores/commands", async (orig) => ({
  ...(await orig<typeof import("@/stores/commands")>()),
  runCommandForResult: (name: string, args: Record<string, string>, opts: { ctx?: { activeThreadId?: string } } = {}) => {
    runs.push({ name, args, thread: opts.ctx?.activeThreadId ?? "" });
    return Promise.resolve({ message: "", resultJson: name === "thread.snooze-options" ? events : "" });
  },
  runCommand: (name: string, args: Record<string, string>, ctx: { activeThreadId?: string }) => {
    runs.push({ name, args, thread: ctx.activeThreadId ?? "" });
    return Promise.resolve(true);
  },
}));

/** Plain parts: the menus' Radix items are not what these tests read. */
function Item({ onSelect, children, ...rest }: { onSelect: () => void; children?: ReactNode; [data: `data-${string}`]: string | undefined }) {
  return (
    <button type="button" onClick={onSelect} {...rest}>
      {children}
    </button>
  );
}
const Plain = ({ children, ...rest }: { children?: ReactNode; className?: string }) => <div {...rest}>{children}</div>;
const kit: MenuKit = { Item, Separator: () => <hr />, Shortcut: Plain, Label: (p) => <div data-testid="menu-label">{p.children}</div>, Sub: Plain, SubTrigger: Plain, SubContent: Plain, promptAfterInPlace: false, rowInView: true };

const ALL = ["checks-done", "review", "merged", "comment", "head-pushed", "closed", "review-requested"];
const pr = (number: number, title: string, conditions = ALL) => ({ target: { kind: "pr", repo: "acme/web", number }, title, conditions });
const on = (plugin: string, event: string) => ({ kind: "plugin", plugin, event });

function setEvents(o: { pullRequests?: unknown[]; plugins?: unknown[]; recentPlugins?: unknown[] }): void {
  events = JSON.stringify(o);
}

function setChecked(v: string[] | undefined): void {
  useSettingsStore.setState({ snapshot: { values: v === undefined ? {} : { "threads.snooze_events": listSetting(v) }, path: "", revision: 1, loadError: "", issues: [], restartPending: [] } });
}

/** The submenu as lines: a label line's text, or an item's event key. */
function lines(): string[] {
  const menu = screen.getByTestId("snooze-events");
  return [...menu.querySelectorAll<HTMLElement>("[data-testid=menu-label], [data-testid=snooze-event], [data-testid=snooze-more-events], [data-testid=snooze-choose-events]")].map(
    (el) => (el.dataset.testid === "menu-label" ? `label ${el.textContent}` : (el.dataset.event ?? el.textContent)),
  );
}

beforeEach(() => {
  runs.length = 0;
  useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "Fix login", savedAtMs: null, projectId: "", worktreePath: "/tmp/x", projectIds: [], checkoutPaths: [] } as unknown as ThreadView }, order: ["s-1"] });
  setChecked(undefined);
});

afterEach(() => {
  cleanup();
});

describe("Until event", () => {
  it("lists up to three pull requests, each a label line over its checked events, then up to three plugin events, then the two links", async () => {
    setEvents({
      pullRequests: [pr(812, "Fix login"), pr(790, "Docs", ["merged", "comment"]), pr(700, "Old", ["comment"]), pr(650, "Cache"), pr(600, "Fourth")],
      plugins: [
        { target: on("hello", "tick"), title: "Tick", pluginName: "Hello" },
        { target: on("doc-preview", "deploy"), title: "Preview deployed", pluginName: "Doc Preview" },
        { target: on("disk-watch", "low"), title: "Disk low", pluginName: "Disk Watch" },
        { target: on("test-watcher", "tests-finished"), title: "Tests finished", pluginName: "Test Watcher" },
      ],
      recentPlugins: [on("test-watcher", "tests-finished")],
    });
    setChecked(["checks-done", "review", "merged", "plugin:hello/tick", "plugin:disk-watch/low", "plugin:doc-preview/deploy"]);
    render(<SnoozePresetItems id="s-1" Item={Item} Separator={() => <hr />} kit={kit} />);
    await screen.findByTestId("snooze-until-event");
    expect(lines()).toEqual([
      "label #812Fix login",
      "acme/web#812 checks-done",
      "acme/web#812 review",
      "acme/web#812 merged",
      "label #790Docs",
      "acme/web#790 merged",
      "label #650Cache",
      "acme/web#650 checks-done",
      "acme/web#650 review",
      "acme/web#650 merged",
      "label Plugins",
      // The recent one, then the checked ones in the daemon's order: disk-watch/low is past three.
      "test-watcher/tests-finished",
      "hello/tick",
      "doc-preview/deploy",
      "More events…",
      "Choose what shows here…",
    ]);
    // The plugin's name on the right of its event.
    const first = screen.getAllByTestId("snooze-event").find((b) => b.dataset.event === "doc-preview/deploy");
    expect(within(first as HTMLElement).getByTestId("snooze-event-plugin").textContent).toBe("Doc Preview");
    expect(runs[0]).toEqual({ name: "thread.snooze-options", args: { thread: "s-1" }, thread: "s-1" });
  });

  it("is hidden when the thread has nothing to wait on, and in the bulk menu", async () => {
    setEvents({ pullRequests: [pr(812, "Fix login", [])] });
    render(<SnoozePresetItems id="s-1" Item={Item} Separator={() => <hr />} kit={kit} />);
    await waitFor(() => {
      expect(runs.some((r) => r.name === "thread.snooze-options")).toBe(true);
    });
    await act(() => Promise.resolve());
    expect(screen.queryByTestId("snooze-until-event")).toBeNull();
    cleanup();
    runs.length = 0;
    setEvents({ pullRequests: [pr(812, "Fix login")] });
    render(<SnoozePresetItems id="s-1" ids={["s-1", "s-2"]} Item={Item} Separator={() => <hr />} kit={kit} />);
    await act(() => Promise.resolve());
    expect(screen.queryByTestId("snooze-until-event")).toBeNull();
    expect(runs).toEqual([]);
  });

  it("keeps More events when nothing is checked", async () => {
    setEvents({ pullRequests: [pr(812, "Fix login")], plugins: [{ target: on("hello", "tick"), title: "Tick", pluginName: "Hello" }] });
    setChecked([]);
    render(<SnoozePresetItems id="s-1" Item={Item} Separator={() => <hr />} kit={kit} />);
    await screen.findByTestId("snooze-until-event");
    expect(lines()).toEqual(["More events…", "Choose what shows here…"]);
  });

  it("snoozes until the event picked with thread.snooze", async () => {
    setEvents({ pullRequests: [pr(812, "Fix login")], plugins: [{ target: on("hello", "tick"), title: "Tick", pluginName: "Hello", args: [{ name: "every", value: "10s" }] }], recentPlugins: [on("hello", "tick")] });
    render(<SnoozePresetItems id="s-1" Item={Item} Separator={() => <hr />} kit={kit} />);
    await screen.findByTestId("snooze-until-event");
    const items = screen.getAllByTestId("snooze-event");
    fireEvent.click(items.find((b) => b.dataset.event === "acme/web#812 merged") as HTMLElement);
    fireEvent.click(items.find((b) => b.dataset.event === "hello/tick") as HTMLElement);
    expect(runs.slice(1)).toEqual([
      { name: "thread.snooze", args: { repo: "acme/web", number: "812", until: "merged" }, thread: "s-1" },
      { name: "thread.snooze", args: { plugin: "hello/tick", arg: "every=10s" }, thread: "s-1" },
    ]);
  });

  it("opens More events, and Settings at its section", async () => {
    setEvents({ pullRequests: [pr(812, "Fix login")] });
    render(<AppDialogOutlet />);
    render(<SnoozePresetItems id="s-1" Item={Item} Separator={() => <hr />} kit={kit} />);
    fireEvent.click(await screen.findByTestId("snooze-more-events"));
    await waitFor(() => {
      expect(picker()).toEqual({ threadId: "s-1" });
    });
    fireEvent.click(screen.getByTestId("snooze-choose-events"));
    expect(useViewsStore.getState()).toMatchObject({ settingsOpen: true, settingsPage: "general" });
  });
});

/** What More events was opened with, while it shows (in the app's outlet); undefined when it does not. */
const picker = () => openedDialogs.getState().find((e) => e.open && e.definition === (SnoozeEventPicker as unknown))?.props;

describe("More events", () => {
  const keys = () => screen.getAllByTestId("goto-row").map((r) => r.dataset.key);
  /** More events for s-1, as the Until event menu opens it (two frames after its pick). */
  async function openPicker(): Promise<void> {
    render(<AppDialogOutlet />);
    openSnoozeEventPicker("s-1");
    await screen.findByTestId("snooze-event-dialog");
  }

  it("lists every event; typing filters; Enter snoozes until the one under the cursor", async () => {
    setEvents({
      pullRequests: [pr(812, "Fix login", ["checks-done", "merged", "comment"]), pr(790, "Docs", ["merged"])],
      plugins: [{ target: on("doc-preview", "deploy"), title: "Preview deployed", pluginName: "Doc Preview" }],
    });
    await openPicker();
    await waitFor(() => {
      expect(screen.getAllByTestId("goto-row")).toHaveLength(5);
    });
    const filter = screen.getByTestId("goto-input");
    fireEvent.change(filter, { target: { value: "812 merged" } });
    await waitFor(() => {
      expect(keys()).toEqual(["pr:acme/web#812:merged"]);
    });
    fireEvent.change(filter, { target: { value: "deploy" } });
    await waitFor(() => {
      expect(keys()).toEqual(["plugin:doc-preview/deploy"]);
    });
    fireEvent.keyDown(filter, { key: "Enter" });
    // A second Enter while it fades out picks nothing.
    fireEvent.keyDown(filter, { key: "Enter" });
    await waitFor(() => {
      expect(runs.filter((r) => r.name === "thread.snooze")).toEqual([{ name: "thread.snooze", args: { plugin: "doc-preview/deploy" }, thread: "s-1" }]);
    });
    expect(picker()).toBeUndefined();
  });

  it("says the thread's name under its title, no keys as text, and Cancel snoozes nothing", async () => {
    setEvents({ pullRequests: [pr(812, "Fix login", ["merged"])], plugins: [] });
    await openPicker();
    const dialog = screen.getByTestId("snooze-event-dialog");
    expect(within(dialog).getByRole("heading").textContent).toBe("Snooze until");
    expect(screen.getByTestId("snooze-event-thread").textContent).toBe("Fix login");
    expect(screen.queryByTestId("goto-hints")).toBeNull();
    await waitFor(() => {
      expect(keys()).toEqual(["pr:acme/web#812:merged"]);
    });
    const before = runs.length;
    fireEvent.click(screen.getByTestId("snooze-event-cancel"));
    expect(picker()).toBeUndefined();
    await Promise.resolve();
    expect(runs.slice(before).filter((r) => r.name === "thread.snooze")).toEqual([]);
  });
});
