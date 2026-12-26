import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativePage } from "./NativePage";
import { BACKOFF_MS, createSpare, HIDDEN_MS, IDLE_MS, startSpare, type Spare } from "./spareDocument";

vi.mock("@/api/host", () => ({ inHost: () => true }));

const packets: Record<string, unknown>[] = [];
const port = { postMessage: (p: Record<string, unknown>) => { packets.push(p); }, documentsOnly: false };
let hidden = false;
const mounts = () => packets.filter((p) => p.type === "mount");
const closes = () => packets.filter((p) => p.type === "close").map((p) => p.id);

beforeEach(() => {
  packets.length = 0;
  hidden = false;
  port.documentsOnly = false;
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the window's spare", () => {
  let spare: Spare;
  beforeEach(() => {
    spare = createSpare({ port: () => port, theme: () => ({ scheme: "dark", background: "#101010" }), hidden: () => hidden });
    spare.available();
  });
  afterEach(() => { spare.stop(); });

  /** The spare is made and has loaded; its id. */
  function ready() {
    vi.advanceTimersByTime(IDLE_MS);
    const id = mounts().at(-1)?.id as string;
    spare.hear(id, "load");
    return id;
  }

  it("is made once the window is quiet, as an empty document with no page in it", () => {
    vi.advanceTimersByTime(IDLE_MS - 1);
    spare.busy();
    vi.advanceTimersByTime(IDLE_MS - 1);
    expect(mounts()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(mounts()).toEqual([{
      type: "mount", id: expect.any(String) as string, spare: true, srcDoc: `<!doctype html><meta charset="utf-8">`, name: "",
      assets: {}, packageSession: expect.stringMatching(/^spare:/) as string, scheme: "dark", background: "#101010",
    }]);
  });

  it("is not taken while it loads: the page gets a new document, and waits for nothing", () => {
    vi.advanceTimersByTime(IDLE_MS);
    expect(mounts()).toHaveLength(1);
    expect(spare.take()).toBeUndefined();
  });

  it("is taken once it has loaded, and the next is made at idle", () => {
    const id = ready();
    expect(spare.take()?.id).toBe(id);
    expect(spare.take()).toBeUndefined();
    vi.advanceTimersByTime(IDLE_MS);
    expect(mounts()).toHaveLength(2);
    expect(mounts()[1]?.id).not.toBe(id);
  });

  it("is not taken once its process has ended, and the next comes only after a while", () => {
    const id = ready();
    spare.hear(id, "failed");
    expect(spare.take()).toBeUndefined();
    expect(closes()).toEqual([id]);
    vi.advanceTimersByTime(BACKOFF_MS - 1);
    expect(mounts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(mounts()).toHaveLength(2);
  });

  it("is given up under memory pressure, and not made again at once", () => {
    const id = ready();
    spare.pressure();
    expect(closes()).toEqual([id]);
    expect(spare.take()).toBeUndefined();
    vi.advanceTimersByTime(BACKOFF_MS - 1);
    expect(mounts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(mounts()).toHaveLength(2);
  });

  it("is given up when the window has been out of sight for minutes, and made again when it is back", () => {
    const id = ready();
    hidden = true;
    spare.visibility();
    vi.advanceTimersByTime(HIDDEN_MS - 1);
    hidden = false;
    spare.visibility();
    vi.advanceTimersByTime(HIDDEN_MS);
    expect(closes()).toEqual([]);
    hidden = true;
    spare.visibility();
    vi.advanceTimersByTime(HIDDEN_MS);
    expect(closes()).toEqual([id]);
    vi.advanceTimersByTime(IDLE_MS);
    expect(mounts()).toHaveLength(1);
    hidden = false;
    spare.visibility();
    vi.advanceTimersByTime(IDLE_MS);
    expect(mounts()).toHaveLength(2);
  });

  it("is never made where page views are no process of their own (a browser's stand-in)", () => {
    port.documentsOnly = true;
    vi.advanceTimersByTime(IDLE_MS);
    expect(mounts()).toEqual([]);
  });
});

it("is where a package's page starts, and no other page", () => {
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: port } });
  startSpare();
  const page = (tab: string, packageSession?: string) => (
    <NativePage key={tab} srcDoc="<p>file</p>" packageSession={packageSession} attach={() => {}} scheme="dark" background="#000" name={tab} testId={tab}
      blocked={false} onEnter={() => {}} onMessage={() => {}} onLoad={() => {}} onFailed={() => {}} />
  );
  act(() => { vi.advanceTimersByTime(IDLE_MS); });
  const spareId = mounts()[0]?.id;
  act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: spareId, packet: { type: "load" }, present: false } })); });

  // An artifact's document has no package, whose files a spare view could be given.
  render(page("artifact"));
  expect(mounts()[1]).not.toHaveProperty("take");
  expect(mounts()[1]?.id).not.toBe(spareId);

  render(page("plugin", "s1"));
  expect(mounts()[2]).toMatchObject({ id: spareId, take: true, srcDoc: "<p>file</p>", packageSession: "s1" });

  // The next page of a package, before another spare is up, gets a new document.
  render(page("second", "s1"));
  expect(mounts()[3]).not.toHaveProperty("take");
});
