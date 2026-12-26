import { expect, it, vi } from "vitest";
import { pageOperations } from "@/api/pageOperations";
import BRIDGE from "../../../../../internal/bridge/bridge.js?raw";
import FRAME from "../../../../../internal/preview/frame.js?raw";
import relay from "./pageHost.js?raw";

const documentURL = "cf-document://plugin/one/index.html";

// Inject the same isolated-world script as WKWebView. A synthetic DOM
// MessageEvent cannot model a trusted transfer, so drive that listener here.
function documentPort() {
  const native = vi.fn<(packet: unknown) => void>();
  const world = {
    webkit: { messageHandlers: { pagePort: { postMessage: native } } },
    deliver: vi.fn<(packet: object, url: string) => void>(),
  };
  const listeners = new Map<string, (event: object) => void>();
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "location", "addEventListener", "removeEventListener", relay) as (...args: unknown[]) => void;
  run(world, { protocol: "cf-document:", href: documentURL }, listeners.set.bind(listeners), listeners.delete.bind(listeners));
  function connect(overrides = {}) {
    const port = { postMessage: vi.fn(), onmessage: null as null | ((event: { data: object }) => void) };
    listeners.get("message")?.({
      data: "cf:view:connect", source: world, isTrusted: true, ports: [port],
      origin: "null", stopImmediatePropagation: vi.fn(), ...overrides,
    });
    return port;
  }
  /** A pointer press in the page, as the browser dispatches it. */
  const press = (isTrusted = true) => { listeners.get("pointerdown")?.({ isTrusted }); };
  return { native, connect, deliver: world.deliver, press };
}

const origin = "http://127.0.0.1:12345";
const href = origin + "/preview/a/report.html";

/** The same in a trusted HTML page, which the daemon serves: the page is a window of its own, with the bridge in it. */
function previewDocument() {
  const postMessage = vi.fn();
  const world = { webkit: { messageHandlers: { pagePort: { postMessage } } }, postMessage: vi.fn(),
    dispatchEvent: vi.fn<(event: Event) => void>(), leave: vi.fn<() => Promise<void>>(),
    deliver: vi.fn<(packet: object, url: string) => void>() };
  const listeners = new Map<string, (event: object) => void>();
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "location", "addEventListener", relay) as (...args: unknown[]) => void;
  run(world, { protocol: "http:", href, origin }, listeners.set.bind(listeners));
  return { postMessage, world, receive: listeners.get("message") };
}

it("sends on every message of the page's two scripts", () => {
  const { postMessage, world, receive } = previewDocument();
  // A frame within a page hands these two to the page itself (frame.js), and the app sends them.
  const down = new Set(["cf:ping", "cf:reload", "cf:view:find"]);
  const types = [...new Set([...(BRIDGE + FRAME).matchAll(/"(cf:[a-z:-]+)"/g)].flatMap(([, type]) => type && !down.has(type) ? [type] : []))];
  const replies = ["cf:ready", "cf:result", "cf:resource", "cf:pending", "cf:resume", "cf:storage", "cf:theme", "cf:jsx"];
  const asks = types.filter((type) => !replies.includes(type));
  expect(asks).toEqual(expect.arrayContaining(["cf:read", "cf:watch", "cf:unwatch", "cf:invoke", "cf:gone", "cf:store", "cf:here"]));
  for (const type of types) {
    postMessage.mockClear();
    receive?.({ isTrusted: true, source: world, origin, data: { type } });
    expect([type, postMessage.mock.calls.length]).toEqual([type, asks.includes(type) ? 1 : 0]);
  }
});

it("tells a page whose view closes that it goes, and is done once all it said then was sent on", async () => {
  const { postMessage, world, receive } = previewDocument();
  const queue: object[] = [];
  world.postMessage.mockImplementation((data: object) => queue.push(data));
  world.dispatchEvent.mockImplementation((event) => { if (event.type === "pagehide") queue.push({ type: "cf:store" }); });
  postMessage.mockClear();
  let done = false;
  const left = world.leave().then(() => { done = true; });
  const stop = vi.fn();
  for (const data of queue) {
    await Promise.resolve();
    expect(done).toBe(false);
    receive?.({ isTrusted: true, source: world, origin, data, stopImmediatePropagation: stop });
  }
  await left;
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: "message", documentURL: href, origin, json: JSON.stringify({ type: "cf:store" }), input: false });
  // The page never sees the relay's own message.
  expect(stop).toHaveBeenCalledOnce();
});

it("isolates the verified preview channel from SDK ports, subframes and host replies", () => {
  const { postMessage, world, receive } = previewDocument();
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: "ready", documentURL: href });
  postMessage.mockClear();
  const data = { type: "cf:hello", nonce: "token" };
  const event = { isTrusted: true, source: world, origin, data };
  for (const partial of [{ source: {} }, { isTrusted: false }, { origin: "null" }, { data: "cf:view:connect" },
    { data: { type: "cf:ready" } }, { data: { type: "cf:view:invoke" } }]) receive?.({ ...event, ...partial });
  expect(postMessage).not.toHaveBeenCalled();
  receive?.(event);
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: "message", documentURL: href, origin, json: JSON.stringify(data), input: false });
  // A run, an invoke, a read and a fetch carry the input they came just after (bridgeHost.ts), and nothing else does.
  for (const type of ["cf:run", "cf:read", "cf:fetch", "cf:invoke", "cf:store"]) {
    postMessage.mockClear();
    receive?.({ ...event, data: { type } });
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: "message", documentURL: href, origin, json: JSON.stringify({ type }), input: type !== "cf:store" });
  }
  postMessage.mockClear();
  world.deliver({ type: "post", data }, "stale");
  world.deliver({ type: "post", data }, href);
  expect(world.postMessage).toHaveBeenCalledExactlyOnceWith(data, origin);
});

it("binds a single private port to the opaque main document", () => {
  const { connect, native, deliver } = documentPort();
  connect({ source: {} });
  connect({ isTrusted: false });
  connect({ ports: [] });
  expect(native).not.toHaveBeenCalled();
  const port = connect();
  expect(native).toHaveBeenCalledExactlyOnceWith({ type: "ready", documentURL });
  const other = connect();
  const snapshot = { type: "post", data: { type: "cf:view:snapshot" } };
  deliver(snapshot, "cf-document://plugin/previous/index.html");
  expect(port.postMessage).not.toHaveBeenCalled();
  deliver(snapshot, documentURL);
  expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: "cf:view:snapshot" });
  expect(other.postMessage).not.toHaveBeenCalled();
  expect(other.onmessage).toBeNull();
});

it("refuses a document without an opaque origin", () => {
  const { connect, native } = documentPort();
  expect(connect({ origin: "cf-document://plugin" }).onmessage).toBeNull();
  expect(native).toHaveBeenCalledExactlyOnceWith({ type: "failed", documentURL });
});

it("marks input independently of plugin fields and limits the serialized envelope", () => {
  const { connect, native } = documentPort();
  const port = connect();
  function send(data: object) {
    native.mockClear();
    port.onmessage?.({ data });
  }
  // What may act, and the one-shot reads and fetches that hold its press (pageGesture.ts).
  for (const type of ["cf:chord", "cf:view:act", "cf:view:invoke", "cf:view:request", "cf:view:credential",
    "cf:view:read", "cf:view:fetch", "cf:view:credentialStatus", "cf:view:credentialFetch"]) {
    send({ type, input: false });
    expect(native).toHaveBeenCalledWith(expect.objectContaining({ input: true, origin: "null" }));
  }
  // A watch never ends, so it holds nothing.
  send({ type: "cf:view:watchResources", input: true });
  expect(native).toHaveBeenCalledWith(expect.objectContaining({ input: false }));
  const state = "x".repeat(17000);
  send({ type: "cf:view:remember", state });
  expect(native).not.toHaveBeenCalled();
  send({ type: "cf:view:draft", state, input: true });
  expect(native).toHaveBeenCalledWith(expect.objectContaining({ input: false }));
  send({ type: "cf:view:invoke", state: state.repeat(25) });
  expect(native).not.toHaveBeenCalled();
});

// pagePrefetches.ts: the window loads what a press opens when the read ahead comes with it.
it("marks a read ahead as input only when it follows a real pointer press within two frames, and one per press", () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  const { connect, native, press } = documentPort();
  const port = connect();
  const sent = (data: object) => {
    native.mockClear();
    port.onmessage?.({ data });
    return (native.mock.calls[0]?.[0] as { input?: boolean } | undefined)?.input;
  };
  const prefetch = { type: "cf:view:prefetch", id: 1, command: "diff.get", args: {} };
  expect(sent(prefetch)).toBe(false);
  press();
  vi.advanceTimersByTime(20);
  expect(sent(prefetch)).toBe(true);
  // The press is taken: an effect's or a hover's that follows has none.
  expect(sent(prefetch)).toBe(false);
  press();
  vi.advanceTimersByTime(40);
  expect(sent(prefetch)).toBe(false);
  // One the page dispatched itself is no press.
  press(false);
  expect(sent(prefetch)).toBe(false);
  // Nor does a press give another message that holds nothing the input.
  press();
  expect(sent({ type: "cf:view:watchResources" })).toBe(false);
  vi.useRealTimers();
});

it("has room for the largest arguments that an action declares", () => {
  const { connect, native } = documentPort();
  const port = connect();
  native.mockClear();
  for (const [command, { kind, argsLimit }] of pageOperations) {
    if (kind === "read") continue;
    const data = { type: "cf:view:invoke", id: 1, version: 1, command, args: { text: "" } };
    data.args.text = "x".repeat(argsLimit - JSON.stringify(data.args).length);
    port.onmessage?.({ data });
    expect(native, command).toHaveBeenLastCalledWith(expect.objectContaining({ json: JSON.stringify(data) }));
  }
});
