import { expect, it, vi } from "vitest";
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
  return { native, connect, deliver: world.deliver };
}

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
  for (const type of ["cf:chord", "cf:view:act", "cf:view:invoke", "cf:view:request", "cf:view:credential"]) {
    send({ type, input: false });
    expect(native).toHaveBeenCalledWith(expect.objectContaining({ input: true, origin: "null" }));
  }
  send({ type: "cf:view:credentialStatus", input: true });
  expect(native).toHaveBeenCalledWith(expect.objectContaining({ input: false }));
  const state = "x".repeat(17000);
  send({ type: "cf:view:remember", state });
  expect(native).not.toHaveBeenCalled();
  send({ type: "cf:view:draft", state, input: true });
  expect(native).toHaveBeenCalledWith(expect.objectContaining({ input: false }));
  send({ type: "cf:view:invoke", command: "pr.comment", state });
  expect(native).toHaveBeenCalledWith(expect.objectContaining({ input: true }));
  send({ type: "cf:view:invoke", command: "pr.refresh", state });
  expect(native).not.toHaveBeenCalled();
});
