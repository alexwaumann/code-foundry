/**
 * What a page's act gets from the daemon, for tests that mock src/api/pageAct.ts.
 *
 * For a unit of the act itself, mock it with bare functions
 * (`actPage: vi.fn(), answerPage: vi.fn()` over the module) and answer with
 * `asks` and `did`. For a page's component, where what matters is what the page called and what
 * it heard, `pageCall` stands for the daemon of a plugin's page: its reads (readPluginPage), its
 * acts and the window's answers all reach it, as (call, signal, answer?), and its reply is a
 * PageReply (`...pageActFakes` over the module, which keeps the rest of it).
 */
import { vi } from "vitest";
import type { PageActView, PageAskView } from "@/api/pageAct";
import type { PageRefInit } from "@/api/pageRef";
import type { FrontendCall } from "@/api/plugin";
import type { PageReply } from "@/api/pageActRun";

/** The daemon's question, which ends in `ms` unanswered. */
export const asks = (q: Omit<PageAskView, "expiresAtMs">, ms = 120_000): PageActView => ({ asked: { ...q, expiresAtMs: Date.now() + ms } });

/** What the act did: its message, its result as JSON (data), and its exit code. */
export const did = (message = "", data?: unknown, exitCode = 0): PageActView =>
  ({ asked: null, message, resultJson: data === undefined ? "" : JSON.stringify(data), exitCode });

/** The daemon of a plugin's page: a read or an act, or the window's answer to the act's question. */
export const pageCall = vi.fn<(call: FrontendCall, signal: AbortSignal, answer?: { id: string; allow: boolean }) => Promise<PageReply>>();

/** A plugin's page call as the page made it, from the page the window names. */
function callOf(page: PageRefInit, command: string, argsJson: string, yes: boolean): FrontendCall {
  if (page.page?.case !== "plugin") throw new Error("pageCall is for a plugin's page");
  const { instance = "", binding = "", version = 0n, tabId = "" } = page.page.value;
  return { instance, binding, version: Number(version), command, argsJson, readOnly: false, tabId, ...(yes && { yes: true }) };
}

const viewOf = (reply: PageReply): PageActView => reply.question
  ? { asked: { ...reply.question, expiresAtMs: Date.now() + 120_000 } }
  : { asked: null, message: reply.message, resultJson: reply.data == null ? "" : JSON.stringify(reply.data), exitCode: reply.exitCode };

// The call that each open question was asked for, which its answer names.
const asked = new Map<string, FrontendCall>();

export const pageActFakes = {
  actPage: (page: PageRefInit, command: string, argsJson: string, opts: { yes: boolean; signal: AbortSignal }) => {
    const call = callOf(page, command, argsJson, opts.yes);
    return pageCall(call, opts.signal).then(reply => {
      if (reply.question) asked.set(reply.question.id, call);
      return viewOf(reply);
    });
  },
  answerPage: (page: PageRefInit, id: string, allow: boolean, opts: { signal?: AbortSignal } = {}) =>
    pageCall(asked.get(id) ?? callOf(page, "", "", false), opts.signal ?? new AbortController().signal, { id, allow }).then(viewOf),
};
