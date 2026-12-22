import { expect, it, vi } from "vitest";
import type { ViewClient } from "@/pagelib/view";
import { documentSource } from "./documentSource";
import { pageClient as client } from "./pageCalls";
import { testPageChannel } from "./testPageChannel";

function load(artifact: boolean) {
  const channel = testPageChannel();
  const page = new EventTarget();
  const bridge = { postMessage: vi.fn() } as unknown as { cfView: ViewClient; cf: object };
  const script = document.createElement("script");
  if (artifact) script.setAttribute("data-artifact", "");
  // Exercise the shipped SDK in a fresh scope, outside the shell window.
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "MessageChannel", "document", "addEventListener", client) as (...args: unknown[]) => void;
  // A real document, so that whatever the client asks of one is there. jsdom has no fonts: ones
  // that never load keep a capture's paint report, which no test here reads, from starting.
  const doc = Object.defineProperties(document.implementation.createHTMLDocument(), {
    currentScript: { value: script }, fonts: { value: { ready: new Promise(() => undefined) } },
  });
  run(bridge, channel.Channel, doc, page.addEventListener.bind(page));
  return { ...channel, page: bridge, sdk: bridge.cfView };
}

it("lets only a self-contained document ask to work while its tab is hidden", () => {
  expect(documentSource("<main/>")).not.toContain("<script data-artifact>");
  expect(load(false).sdk).not.toHaveProperty("workInBackground");
  const { sdk, post } = load(true);
  sdk.workInBackground?.(); // also before it is connected
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: "cf:view:background" });
  const src = documentSource("<main/>", { artifact: true });
  expect(src.indexOf("<script data-artifact>")).toBeGreaterThan(0);
  expect(src.indexOf("<script data-artifact>")).toBeLessThan(src.indexOf("<main/>"));
  expect(src).not.toContain("cf-package://");
});

it.each([true, false])("has the four calls and copyText under the name that other pages have them by (artifact %s)", artifact => {
  const { page, sdk } = load(artifact);
  const of = Object.entries(sdk).filter(([name]) => ["read", "watch", "invoke", "fetch"].includes(name));
  expect(page.cf).toEqual({ ...Object.fromEntries(of), copyText: expect.any(Function) as unknown });
  expect(of).toHaveLength(4);
});

it.each([true, false])("uses the credential gesture for setup and read cancellation for service calls (artifact %s)", async artifact => {
  const { sdk, post, receive } = load(artifact);
  const credentials = sdk.credentials;
  if (!credentials) throw new Error("Missing credential SDK");
  receive("snapshot", { instance: "demo", version: 1, theme: {}, scheme: "light" });
  const origin = "https://api.test";
  const edit = credentials.configure("tracker", { origin });
  expect(post).toHaveBeenCalledWith({ type: "cf:view:credential", id: 1, version: 1, command: "tracker", args: { origin } });
  receive("response", { id: 1, result: { ok: true, data: { saved: true } } });
  await expect(edit).resolves.toEqual({ ok: true, data: { saved: true } });
  const controller = new AbortController();
  const url = origin + "/issues";
  const read = credentials.fetch("tracker", url, { signal: controller.signal });
  expect(post).toHaveBeenCalledWith({ type: "cf:view:credentialFetch", id: 2, version: 1, command: "tracker", args: { url } });
  controller.abort();
  await expect(read).resolves.toMatchObject({ ok: false, code: "cancelled" });
  expect(post).toHaveBeenCalledWith({ type: "cf:view:cancelRead", id: 2 });
});

it("keeps credential values and plugin identity out of the SDK calls", async () => {
  expect(load(true).sdk.credentials).toBeDefined();
  const { sdk, post, receive } = load(false);
  const credentials = sdk.credentials;
  if (!credentials) throw new Error("Missing credential SDK");
  receive("snapshot", { instance: "demo", version: 2, theme: {}, scheme: "light" });
  await expect(credentials.configure("other/key")).resolves.toMatchObject({ ok: false });
  expect(post).not.toHaveBeenCalled();
  const lookup = credentials.status("tracker");
  expect(post).toHaveBeenCalledWith({ type: "cf:view:credentialStatus", id: 1, version: 2, command: "tracker", args: {} });
  receive("response", { id: 1, result: { ok: true, data: { saved: false } } });
  await expect(lookup).resolves.toEqual({ ok: true, data: { saved: false } });
  const controller = new AbortController();
  const edit = credentials.configure("tracker", { signal: controller.signal });
  expect(post).toHaveBeenCalledWith({ type: "cf:view:credential", id: 2, version: 2, command: "tracker", args: {} });
  controller.abort();
  await expect(edit).resolves.toMatchObject({ ok: false, code: "cancelled" });
  expect(post).toHaveBeenCalledWith({ type: "cf:view:cancelInvoke", id: 2 });
  receive("snapshot", { instance: "demo", version: 3, theme: {}, scheme: "light", capture: true });
  await expect(credentials.configure("tracker")).resolves.toMatchObject({ ok: false });
});

it("sends an artifact's early reads at once and holds a plugin's until it is connected", async () => {
  const { sdk, post, receive } = load(true);
  const read = sdk.read("pr.viewer");
  expect(post).toHaveBeenCalledWith({ type: "cf:view:read", id: 1, command: "pr.viewer", args: {}, version: 1 });
  const result = { ok: true, data: { authenticated: false } };
  receive("response", { id: 1, result });
  await expect(read).resolves.toEqual(result);
  const plugin = load(false);
  const early = plugin.sdk.read("pr.viewer");
  expect(plugin.post).not.toHaveBeenCalled();
  plugin.receive("snapshot", { instance: "demo", version: 4, theme: {}, reads: ["pr.viewer"], scheme: "light" });
  expect(plugin.post).toHaveBeenCalledExactlyOnceWith({ type: "cf:view:read", id: 1, command: "pr.viewer", args: {}, version: 4 });
  plugin.receive("response", { id: 1, result });
  await expect(early).resolves.toEqual(result);
  await expect(sdk.read("pr.branch", { repo: "a/b", branch: "b".repeat(8192) })).resolves.toMatchObject({ ok: false, code: "invalid" });
  // The shell hears that it was refused, for a check of the page.
  expect(post).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: "cf:view:refused", call: 'cf.read("pr.branch")', code: "invalid" }));
});

it("forwards an artifact's explicit thread id without adding a caller", async () => {
  const { sdk, post, receive } = load(true);
  const read = sdk.read("thread.get", { id: "s-1" });
  expect(post).toHaveBeenCalledWith({ type: "cf:view:read", id: 1, command: "thread.get", args: { id: "s-1" }, version: 1 });
  const result = { ok: true, data: { id: "s-1" } };
  receive("response", { id: 1, result });
  await expect(read).resolves.toEqual(result);
});

it("answers a credential's request with what fetch answers", async () => {
  const { sdk, receive } = load(true);
  receive("snapshot", { instance: "demo", version: 1, theme: {}, scheme: "light" });
  const url = "https://api.test/issues";
  const read = sdk.credentials?.fetch("tracker", url);
  const answer = { status: 403, statusText: "403 Forbidden", url, headers: { "content-type": "application/json", "retry-after": "30" }, body: '{"why":"é"}' };
  receive("response", { id: 1, result: { ok: true, data: answer } });
  const result = await read;
  if (!result?.ok) throw new Error("Expected an answer");
  expect(result.data).toMatchObject({ status: 403, statusText: "403 Forbidden", url });
  expect(result.data.headers["retry-after"]).toBe("30");
  expect(result.data.json()).toEqual({ why: "é" });
  await expect(sdk.credentials?.fetch("tracker", "not a url")).resolves.toMatchObject({ ok: false, code: "invalid" });
  await expect(sdk.credentials?.configure("tracker", { origin: 5 } as never)).resolves.toMatchObject({ ok: false, code: "invalid" });
});

it("opens dialogs only for plugins, and an action can follow one", async () => {
  expect(load(true).sdk.dialogs).toBeUndefined();
  const { sdk, post, receive } = load(false);
  if (!sdk.dialogs) throw new Error("Missing dialog client");
  receive("snapshot", { instance: "demo", version: 1, theme: {}, commands: ["pr.refresh"], scheme: "light" });
  const spec = { kind: "confirm", title: "Sync", confirm: "Continue" } as const;
  const answer = sdk.dialogs.open(spec);
  expect(post).toHaveBeenCalledWith({ type: "cf:view:dialog", id: 1, version: 1, command: "dialogs.open", args: { spec, initial: {} } });
  const action = answer.then(result => {
    if (!result.ok) throw new Error("Expected confirmation");
    void sdk.invoke("pr.refresh", { repo: "owner/repo", number: 1 });
  });
  receive("response", { id: 1, result: { ok: true, data: {} } });
  await action;
  expect(post.mock.lastCall?.[0]).toMatchObject({ type: "cf:view:invoke", id: 2, command: "pr.refresh" });
  receive("response", { id: 2, result: { ok: true } });
});
