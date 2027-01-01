import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSDK } from "./testSDK";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const snap = { instance: "demo", version: 1, reads: [], commands: ["dialog.show"], actions: [], theme: {} };
const options = {
  title: "Keep the draft?",
  notice: { tone: "info" as const, text: "Only this page has it." },
  buttons: [{ id: "keep", label: "Keep" }],
};

describe("a page's ask", () => {
  it.each([
    ["a button", { ok: true, data: { status: "resolved", data: { button: "keep" } } }, { status: "resolved", data: { button: "keep" } }],
    ["a close", { ok: true, data: { status: "cancelled", reason: "escape" } }, { status: "cancelled", reason: "escape" }],
    ["the page's own end of the call", { ok: false, code: "cancelled", error: "the page cancelled it" }, { status: "cancelled", reason: "aborted" }],
  ])("asks with dialog.show and answers %s as the dialog's result", async (_, reply, want) => {
    const { ask, deliver, sent } = await loadSDK();
    deliver("snapshot", snap);
    const answer = ask(options);
    const call = sent("invoke")[0];
    expect(call).toMatchObject({ command: "dialog.show", args: options });
    deliver("response", { id: call?.id, result: reply });
    await expect(answer).resolves.toEqual(want);
  });

  it.each([
    ["too-many", "busy"],
    ["gesture", "refused"],
    ["untrusted", "refused"],
    ["unavailable", "no-window"],
    ["invalid", "invalid"],
  ])("rejects what kept the question from the user (%s) with its code, %s", async (code, want) => {
    const { ask, DialogError, deliver, sent } = await loadSDK();
    deliver("snapshot", snap);
    const answer = ask(options);
    deliver("response", { id: sent("invoke")[0]?.id, result: { ok: false, code, error: "why" } });
    const err: unknown = await answer.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DialogError);
    expect(err).toMatchObject({ code: want, message: "why" });
  });
});
