import { documentFetch, type DocumentCaller } from "@/api/documentFetch";
import { cancelled, failed } from "@/api/pageFailure";
import type { PageFailure } from "@/pagelib/result";
import type { ProxyFetchCall } from "@/api/proxyFetch";
import { BRIDGE_LIMITS } from "@/lib/bridge";
import type { PageHandle } from "@/components/page/NativePage";

const maxRunning = 8;

/** The request in the document's message, or null for one the SDK would not send. */
export function fetchCallOf(args: unknown): ProxyFetchCall | null {
  if (!args || typeof args !== "object") return null;
  const { url, method, headers, body, timeout } = args as Record<string, unknown>;
  if (typeof url !== "string" || !url || typeof method !== "string" || typeof body !== "string" ||
      !headers || typeof headers !== "object" || Array.isArray(headers) ||
      typeof timeout !== "number" || !(timeout > 0)) return null;
  const entries = Object.entries(headers);
  if (!entries.every((e): e is [string, string] => typeof e[1] === "string")) return null;
  const size = entries.reduce((n, [name, value]) => n + name.length + value.length, url.length + method.length + body.length);
  if (size > BRIDGE_LIMITS.fetchChars) return null;
  return { url, method, body, headers: Object.fromEntries(entries), timeoutMs: Math.min(Math.ceil(timeout), BRIDGE_LIMITS.fetchMaxTimeoutMs) };
}

/** One mounted document's SDK fetches. The caller is the shell's, never the document's. They
 * have their own places, apart from the document's calls into Code Foundry. */
export class PageFetches {
  private readonly running = new Map<number, AbortController>();

  /** Answers true for a message it takes. `refused` says why the document may not fetch now. `hold`
   * keeps the page's press while a request that came within it runs (PageGesture.hold). */
  receive(msg: Record<string, unknown>, port: Pick<PageHandle, "post">, caller: DocumentCaller, refused: PageFailure | false, hold?: () => { end: () => void } | undefined): boolean {
    const { type, id } = msg;
    if (type !== "cf:view:fetch" && type !== "cf:view:cancelFetch") return false;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return true;
    if (type === "cf:view:cancelFetch") {
      this.running.get(id)?.abort();
      this.running.delete(id);
      return true;
    }
    if (this.running.has(id)) return true;
    const call = fetchCallOf(msg.args);
    const error = refused || (!call && failed("invalid", "this request cannot be sent")) || (this.running.size >= maxRunning && failed("too-many", "this page already has 8 requests running, the most it may have"));
    const respond = (result: object) => { port.post({ type: "cf:view:response", id, result }, "*"); };
    if (error || !call) {
      respond(error || cancelled);
      return true;
    }
    const controller = new AbortController();
    this.running.set(id, controller);
    const held = hold?.();
    void documentFetch(caller, call, controller.signal).then(result => {
      held?.end();
      if (this.running.get(id) !== controller) return;
      this.running.delete(id);
      respond(result);
    });
    return true;
  }

  /** Ends every request. The document hears of it through port, unless it is gone. */
  stop(port?: Pick<PageHandle, "post"> | null) {
    for (const [id, controller] of this.running) {
      controller.abort();
      port?.post({ type: "cf:view:response", id, result: cancelled }, "*");
    }
    this.running.clear();
  }
}
