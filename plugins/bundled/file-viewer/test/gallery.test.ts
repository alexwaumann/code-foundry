import { describe, expect, mock, test } from "bun:test";
import { followNav, framesNear, moveNav, openIndex, singleKey, startNav, stripScroll } from "../src/galleryMoves";
import { FAILED_READ, ImageFailure, refused, ThumbStore, thumbMime, thumbSize } from "../src/thumbs";

// The app's own gallery's tests (gui/frontend/src/components/gallery), for the page's copy of it.

const path = (n: number) => `/tmp/${String(n)}.png`;

/** A store whose loads the test answers, by path. */
function world(slots = 2) {
  const pending = new Map<string, { resolve: (url: string) => void; reject: (e: unknown) => void; signal: AbortSignal }>();
  const load = mock((p: string, signal: AbortSignal) => new Promise<string>((resolve, reject) => { pending.set(p, { resolve, reject, signal }); }));
  const revoke = mock((_url: string) => undefined);
  return { store: new ThumbStore(load, revoke, slots), load, revoke, pending };
}
const settled = () => new Promise((r) => setTimeout(r, 0));
const loaded = (load: ReturnType<typeof world>["load"]) => load.mock.calls.map(([p]) => p);

describe("thumbnails", () => {
  test("load at most two at once, in the order asked", async () => {
    const { store, load, pending } = world(2);
    for (const n of [1, 2, 3, 4]) store.hold(path(n));
    expect(loaded(load)).toEqual([path(1), path(2)]);
    pending.get(path(1))?.resolve("blob:1");
    await settled();
    expect(loaded(load)).toEqual([path(1), path(2), path(3)]);
    expect(store.peek(path(1))).toEqual({ state: "ready", url: "blob:1" });
    expect(store.peek(path(3))).toEqual({ state: "loading" });
  });

  test("a file is read once for the grid and the filmstrip, and for its copies", async () => {
    const { store, load, pending } = world();
    const release = store.hold(path(1));
    store.hold(path(1));
    pending.get(path(1))?.resolve("blob:1");
    await settled();
    release();
    store.hold(path(1));
    expect(load).toHaveBeenCalledTimes(1);
  });

  test("what scrolled away before it loaded is dropped, queued or running, and loads again when it comes back", async () => {
    const { store, load, pending } = world(1);
    const first = store.hold(path(1));
    const second = store.hold(path(2));
    store.hold(path(3));
    second();
    first();
    expect(pending.get(path(1))?.signal.aborted).toBe(true);
    pending.get(path(1))?.reject(new DOMException("aborted", "AbortError"));
    await settled();
    expect(loaded(load)).toEqual([path(1), path(3)]);
    pending.get(path(3))?.resolve("blob:3");
    await settled();
    store.hold(path(1));
    expect(loaded(load)).toEqual([path(1), path(3), path(1)]);
  });

  test("one no tile shows is kept, for when it scrolls back", async () => {
    const { store, revoke, pending } = world();
    const release = store.hold(path(1));
    pending.get(path(1))?.resolve("blob:1");
    await settled();
    release();
    expect(store.peek(path(1))).toEqual({ state: "ready", url: "blob:1" });
    expect(revoke).not.toHaveBeenCalled();
  });

  test("a failure is said as given, any other as a failed read", async () => {
    const { store, pending } = world();
    store.hold(path(1));
    store.hold(path(2));
    pending.get(path(1))?.reject(new ImageFailure("Not found"));
    pending.get(path(2))?.reject(new Error("permission denied at /private"));
    await settled();
    expect(store.peek(path(1))).toEqual({ state: "failed", reason: "Not found" });
    expect(store.peek(path(2))).toEqual({ state: "failed", reason: FAILED_READ });
  });

  test("only the tiles of the image that changed are told", async () => {
    const { store, pending } = world();
    const one = mock(() => undefined);
    const two = mock(() => undefined);
    store.subscribe(path(1), one);
    const stop = store.subscribe(path(2), two);
    store.hold(path(1));
    store.hold(path(2));
    stop();
    pending.get(path(1))?.resolve("blob:1");
    pending.get(path(2))?.resolve("blob:2");
    await settled();
    expect(one).toHaveBeenCalledTimes(1);
    expect(two).not.toHaveBeenCalled();
  });

  test("clear frees every thumbnail, and one that lands after it, and the store works again", async () => {
    const { store, load, revoke, pending } = world();
    store.hold(path(1));
    const release = store.hold(path(2));
    pending.get(path(1))?.resolve("blob:1");
    await settled();
    store.clear();
    expect(revoke.mock.calls).toEqual([["blob:1"]]);
    expect(pending.get(path(2))?.signal.aborted).toBe(true);
    pending.get(path(2))?.resolve("blob:late");
    await settled();
    expect(revoke.mock.calls).toEqual([["blob:1"], ["blob:late"]]);
    expect(store.peek(path(1))).toEqual({ state: "loading" });
    expect(release).not.toThrow();
    store.hold(path(1));
    expect(load).toHaveBeenCalledTimes(3);
  });

  test("say how to see a file that pages may not read, and only that one", () => {
    expect(refused("invalid", "keys and Code Foundry's own data may not be read: /Users/dev/.ssh/id.svg")).toBe(true);
    expect(refused("invalid", "/etc/x.png is outside your home directory")).toBe(false);
    expect(refused("not-found", "may not be read")).toBe(false);
    expect(refused(undefined, undefined)).toBe(false);
  });

  test("are at most 640 px on a side; a JPEG stays one, anything else may be transparent", () => {
    expect(thumbSize(3000, 2000, 640)).toEqual({ width: 640, height: 427 });
    expect(thumbSize(20, 9000, 640)).toEqual({ width: 1, height: 640 });
    expect(thumbSize(640, 400, 640)).toBeNull();
    expect(thumbSize(0, 0, 640)).toBeNull();
    expect([thumbMime("image/jpeg"), thumbMime("image/webp"), thumbMime("")]).toEqual(["image/jpeg", "image/png", "image/png"]);
  });
});

describe("the single view", () => {
  test("moves with the arrows, holds at the ends and goes back on Escape", () => {
    expect([singleKey("ArrowLeft", 3, 5), singleKey("ArrowUp", 3, 5), singleKey("ArrowRight", 3, 5), singleKey("ArrowDown", 3, 5)]).toEqual([2, 2, 4, 4]);
    expect([singleKey("ArrowLeft", 0, 5), singleKey("ArrowRight", 4, 5)]).toEqual([0, 4]);
    expect(singleKey("Escape", 2, 5)).toBe("grid");
    expect([singleKey("Home", 2, 5), singleKey("Enter", 2, 5), singleKey("a", 2, 5)]).toEqual([null, null, null]);
  });

  test("stays on the copy of a file it shows, and goes to the first one from outside", () => {
    const paths = ["/a.png", "/b.png", "/a.png"];
    expect(openIndex(paths, "/a.png", 2)).toBe(2);
    expect(openIndex(paths, "/a.png", null)).toBe(0);
    expect(openIndex(paths, "/a.png", 1)).toBe(0);
    expect(openIndex(paths, "/gone.png", 1)).toBeNull();
    expect(openIndex(paths, null, 1)).toBeNull();
  });

  test("does not take its own moves coming back late for moves from outside", () => {
    const paths = ["/a.png", "/b.png", "/a.png", "/c.png"];
    let nav = startNav(paths, "/a.png");
    expect(nav.at).toBe(0);
    // → twice, faster than the tab answers: /b.png comes back while /a.png's second copy is open.
    nav = moveNav(moveNav(nav, 1, "/b.png"), 2, "/a.png");
    nav = followNav(nav, paths, "/b.png");
    expect(nav.at).toBe(2);
    nav = followNav(nav, paths, "/a.png");
    expect(nav).toEqual({ at: 2, seen: "/a.png", pending: [] });
    // The tab may say only the last of them.
    nav = followNav(moveNav(moveNav(nav, 3, "/c.png"), null, null), paths, null);
    expect(nav).toEqual({ at: null, seen: null, pending: [] });
    // A path from outside, such as a reload's, or one the images do not have.
    expect(followNav(nav, paths, "/c.png").at).toBe(3);
    expect(followNav(moveNav(nav, 1, "/b.png"), paths, "/gone.png").at).toBeNull();
    expect(followNav(nav, paths, null)).toBe(nav);
  });

  test("brings the filmstrip's frame into view with the least move", () => {
    // A strip 300 wide scrolled to 100: frames are 64 wide with gaps of 8.
    expect(stripScroll(100, 300, 150, 64, 8)).toBe(100);
    expect(stripScroll(100, 300, 400, 64, 8)).toBe(172);
    expect(stripScroll(100, 300, 50, 64, 8)).toBe(42);
    expect(stripScroll(0, 300, 8, 64, 8)).toBe(0);
  });

  test("draws the frames within a strip's width of its view", () => {
    // 72 px a frame: a strip 288 wide at 720 shows frames 9 to 13, and holds 5 to 18.
    expect(framesNear(720, 288, 64, 8)).toEqual([5, 18]);
    expect(framesNear(0, 288, 64, 8)).toEqual([0, 8]);
    expect(framesNear(0, 0, 64, 8)).toEqual([0, 28]);
  });
});
