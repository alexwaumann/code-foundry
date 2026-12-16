import { expect, it, vi } from "vitest";
import type { ViewClient } from "@/pagelib/view";
import { documentSource } from "./documentSource";
import client from "./pageClient.js?raw";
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

it("only includes the permission interface for self-contained artifact documents", () => {
  expect(documentSource("<main/>")).not.toContain("<script data-artifact>");
  expect(load(false).sdk.permissions).toBeUndefined();
  const src = documentSource("<main/>", { artifact: true });
  expect(src.indexOf("<script data-artifact>")).toBeGreaterThan(0);
  expect(src.indexOf("<script data-artifact>")).toBeLessThan(src.indexOf("<main/>"));
  expect(src).not.toContain("cf-package://");
});

it.each([true, false])("has read and watch under the name that other pages have them by (artifact %s)", artifact => {
  const { page, sdk } = load(artifact);
  expect(page.cf).toEqual(Object.fromEntries(Object.entries(sdk).filter(([name]) => name === "read" || name === "watch")));
  expect(Object.keys(page.cf)).toEqual(["read", "watch"]);
});

it.each([true, false])("uses the credential gesture for setup and read cancellation for service calls (artifact %s)", async artifact => {
  const { sdk, post, receive } = load(artifact);
  const credentials = sdk.credentials;
  if (!credentials) throw new Error("Missing credential SDK");
  receive("snapshot", { instance: "demo", version: 1, theme: {}, events: [], scheme: "light" });
  const origin = "https://api.test";
  const edit = credentials.connect("tracker", origin);
  expect(post).toHaveBeenCalledWith({ type: "cf:view:credential", id: 1, version: 1, command: "tracker", args: { origin } });
  receive("response", { id: 1, result: { ok: true, data: { saved: true } } });
  await expect(edit).resolves.toEqual({ ok: true, data: { saved: true } });
  const controller = new AbortController();
  const url = origin + "/issues";
  const read = credentials.fetch("tracker", url, controller.signal);
  expect(post).toHaveBeenCalledWith({ type: "cf:view:credentialFetch", id: 2, version: 1, command: "tracker", args: { url } });
  controller.abort();
  await expect(read).resolves.toMatchObject({ ok: false, reason: "cancelled" });
  expect(post).toHaveBeenCalledWith({ type: "cf:view:cancelRead", id: 2 });
});

it("keeps credential values and plugin identity out of the SDK calls", async () => {
  expect(load(true).sdk.credentials).toBeDefined();
  const { sdk, post, receive } = load(false);
  const credentials = sdk.credentials;
  if (!credentials) throw new Error("Missing credential SDK");
  receive("snapshot", { instance: "demo", version: 2, theme: {}, events: [], scheme: "light" });
  await expect(credentials.configure("other/key")).resolves.toMatchObject({ ok: false });
  expect(post).not.toHaveBeenCalled();
  const lookup = credentials.status("tracker");
  expect(post).toHaveBeenCalledWith({ type: "cf:view:credentialStatus", id: 1, version: 2, command: "tracker", args: {} });
  receive("response", { id: 1, result: { ok: true, data: { saved: false } } });
  await expect(lookup).resolves.toEqual({ ok: true, data: { saved: false } });
  const controller = new AbortController();
  const edit = credentials.configure("tracker", controller.signal);
  expect(post).toHaveBeenCalledWith({ type: "cf:view:credential", id: 2, version: 2, command: "tracker", args: {} });
  controller.abort();
  await expect(edit).resolves.toMatchObject({ ok: false, reason: "cancelled" });
  expect(post).toHaveBeenCalledWith({ type: "cf:view:cancelInvoke", id: 2 });
  receive("snapshot", { instance: "demo", version: 3, theme: {}, events: [], scheme: "light", capture: true });
  await expect(credentials.configure("tracker")).resolves.toMatchObject({ ok: false });
});

it("sends an artifact's early reads at once and holds a plugin's until it is connected", async () => {
  const { sdk, post, receive } = load(true);
  const read = sdk.read("pr.viewer");
  expect(post).toHaveBeenCalledWith({ type: "cf:view:read", id: 1, command: "pr.viewer", args: {}, version: 1 });
  const result = { ok: true, asked: false, data: { authenticated: false }, exitCode: 0, message: "" };
  receive("response", { id: 1, result });
  await expect(read).resolves.toEqual(result);
  const plugin = load(false);
  const early = plugin.sdk.read("pr.viewer");
  expect(plugin.post).not.toHaveBeenCalled();
  plugin.receive("snapshot", { instance: "demo", version: 4, theme: {}, events: [], reads: ["pr.viewer"], scheme: "light" });
  expect(plugin.post).toHaveBeenCalledExactlyOnceWith({ type: "cf:view:read", id: 1, command: "pr.viewer", args: {}, version: 4 });
  plugin.receive("response", { id: 1, result });
  await expect(early).resolves.toEqual(result);
  await expect(sdk.read("pr.branch", { repo: "a/b", branch: "b".repeat(8192) })).resolves.toMatchObject({ ok: false, code: "invalid" });
  expect(post).toHaveBeenCalledTimes(1);
});

it("forwards an artifact's explicit thread id without adding a caller", async () => {
  const { sdk, post, receive } = load(true);
  const read = sdk.read("thread.get", { id: "s-1" });
  expect(post).toHaveBeenCalledWith({ type: "cf:view:read", id: 1, command: "thread.get", args: { id: "s-1" }, version: 1 });
  const result = { ok: true, asked: false, data: { id: "s-1" }, exitCode: 0, message: "" };
  receive("response", { id: 1, result });
  await expect(read).resolves.toEqual(result);
});

it("answers a page that still asks for permissions: all allowed once it may use the API, nothing asked", async () => {
  const { sdk, post, receive } = load(true);
  const permissions = sdk.permissions;
  if (!permissions) throw new Error("expected permissions API");
  const listen = vi.fn(), answered = vi.fn();
  permissions.subscribe(listen)();
  const answers = permissions.request(["pr.read", "projects.read"]);
  void answers.then(answered);
  await Promise.resolve();
  expect(answered).not.toHaveBeenCalled();
  receive("snapshot", { instance: "demo", version: 1, theme: {}, events: [], scheme: "light" });
  await expect(answers).resolves.toEqual({ ok: true, data: { "pr.read": "allow", "projects.read": "allow" } });
  expect(post).not.toHaveBeenCalled();
  expect(listen).not.toHaveBeenCalled();
  // The one group that says what the page needs: its hidden tab keeps working.
  await expect(permissions.request(["background.active"])).resolves.toEqual({ ok: true, data: { "background.active": "allow" } });
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: "cf:view:background" });
});

it("registers named dialogs only for plugins and consumes a confirmed gesture once", async () => {
  expect(load(true).sdk.dialogs).toBeUndefined();
  const { sdk, post, receive } = load(false);
  if (!sdk.dialogs) throw new Error("Missing dialog client");
  receive("snapshot", { instance: "demo", version: 1, theme: {}, events: [], commands: ["pr.refresh"], scheme: "light" });
  const spec = { kind: "confirm", title: "Sync", confirm: "Continue" } as const;
  const remove = sdk.dialogs.register("sync", spec);
  const current = sdk.dialogs.register("sync", { ...spec, title: "Refresh now?" });
  remove();
  const answer = sdk.dialogs.open("sync");
  expect(post).toHaveBeenCalledWith({ type: "cf:view:dialog", id: 1, version: 1, command: "sync", args: { spec: { ...spec, title: "Refresh now?" }, initial: {} } });
  const action = answer.then(result => {
    if (!result.ok) throw new Error("Expected confirmation");
    void sdk.invoke("pr.refresh", { repo: "owner/repo", number: 1 });
    void sdk.invoke("pr.refresh", { repo: "owner/repo", number: 1 });
  });
  receive("response", { id: 1, result: { ok: true, data: {} }, selection: "once" });
  await action;
  expect(post.mock.calls.at(-2)?.[0]).toMatchObject({ selection: "once" });
  expect(post.mock.calls.at(-1)?.[0]).not.toHaveProperty("selection");
  for (const id of [2, 3]) receive("response", { id, result: { ok: true } });
  current();
  await expect(sdk.dialogs.open("sync")).resolves.toMatchObject({ ok: false });
});
