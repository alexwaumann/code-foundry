/**
 * A page check of a self-contained page. Its document runs outside the shell, so a check hears
 * of it what passes over its port: each call with its answer, and what the document says of
 * itself. Nothing that acts runs: nobody is at the page.
 */
import { fetchCall } from "@/lib/bridge";
import type { PageCheckTap } from "@/lib/pageCheck";
import { documentProblemOf, type ErrorSource } from "@/lib/pageErrors";
import type { PageHandle } from "./NativePage";

/** What an author wrote for a message that asks something, null for any other message. */
function callOf({ type, command, args }: Record<string, unknown>): string | null {
  const of = (method: string) => `${method}(${JSON.stringify(command)})`;
  switch (type) {
    case "cf:view:read": return of("cf.read");
    case "cf:view:invoke": return String(command);
    case "cf:view:fetch": return fetchCall(String((args as { url?: unknown } | undefined)?.url));
    case "cf:view:credential": return of("cfView.credentials.configure");
    case "cf:view:credentialStatus": return of("cfView.credentials.status");
    case "cf:view:credentialFetch": return of("cfView.credentials.fetch");
  }
  return null;
}

type Answer = { id?: unknown; result?: { ok: boolean; code?: string; error?: string } };

const ends = new Set(["cf:view:cancelRead", "cf:view:cancelInvoke", "cf:view:cancelFetch", "cf:view:unwatchResource"]);

/** The port of a document that a check watches, and what hears the document's own messages. */
export function checkedPort(port: PageHandle, check: PageCheckTap, source: ErrorSource) {
  // What each call is named, and whether the check still waits for it. A watch is waited for once.
  const calls = new Map<unknown, { call: string; waiting: boolean }>();
  const settle = (id: unknown) => {
    const at = calls.get(id);
    if (!at?.waiting) return;
    at.waiting = false;
    check.busy(-1);
  };
  const answered = ({ id, result }: Answer) => {
    const call = calls.get(id)?.call;
    if (call !== undefined && result && !result.ok) check.problem({ kind: "bridge", call, code: result.code ?? "", message: result.error ?? "", where: "" });
    settle(id);
  };
  let grown = false;
  return {
    port: {
      ...port,
      present: () => false,
      press: () => 0,
      keyed: () => false,
      vouched: () => false,
      sight: () => "away" as const,
      post(data: unknown, target: string) {
        port.post(data, target);
        const msg = data as Answer & { type?: unknown; values?: Answer[] };
        if (msg.type === "cf:view:response") answered(msg);
        else if (msg.type === "cf:view:resource") (msg.values ?? [msg]).forEach(answered);
      },
    } satisfies PageHandle,
    /** Takes a message of the document; true for one that is the check's alone. */
    hear(msg: Record<string, unknown>): boolean {
      const { type, id } = msg;
      const call = callOf(msg);
      const asked = (at: unknown, named: string) => {
        if (calls.has(at)) return;
        calls.set(at, { call: named, waiting: true });
        check.call();
        check.busy(1);
      };
      if (type === "cf:view:watchResources") {
        for (const watch of Array.isArray(msg.watches) ? msg.watches as ({ id?: unknown; command?: unknown } | null)[] : []) asked(watch?.id, `cf.watch(${JSON.stringify(watch?.command)})`);
      } else if (call !== null) {
        asked(id, call);
      } else if (ends.has(String(type))) {
        settle(id);
      } else if (type === "cf:view:ready") {
        check.note({ seq: 0 });
      } else if (type === "cf:view:painted") {
        check.note({});
      } else if (type === "cf:view:pong") {
        const height = typeof msg.height === "number" ? msg.height : 0;
        check.note({ seq: Number(id), height });
        // Once: a page as tall as its window and a margin would grow with every answer.
        if (!grown && height > port.element.clientHeight) {
          grown = true;
          check.resize(height);
        }
        return true;
      } else if (type === "cf:view:refused") {
        check.problem({ kind: "bridge", call: String(msg.call), code: String(msg.code), message: String(msg.error), where: "" });
        return true;
      }
      const problem = documentProblemOf(msg, source);
      if (problem) check.problem(problem);
      return !!problem;
    },
    /** Lets the check ping the document; returns the detach. */
    attach: () => check.attach(seq => { port.post({ type: "cf:view:ping", id: seq }, "*"); }, port.id),
  };
}
