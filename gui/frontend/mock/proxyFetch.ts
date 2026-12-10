/**
 * ThreadService.ProxyFetch (docs/notes/bridge-fetch.md) against a fake upstream: the mock
 * reaches no network. `https://upstream.test/issues` answers a list of issues to
 * `Authorization: Bearer good` and 401 to anything else; `/slow` holds until the caller
 * aborts (a page's cancel reaches the daemon). The daemon's own refusals are mirrored:
 * loopback, unspecified and link-local hosts are InvalidArgument, with its message.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { goQuote } from "./invoke";

export interface MockFetch {
  url: string;
  method: string;
  headers: Record<string, string>;
  aborted: boolean;
}

const fetches: MockFetch[] = [];

/** The daemon's refusedAddr: what a host a page may not reach is, "" for one it may. */
function refusal(host: string): string {
  if (/^(127\.|localhost$|\[::1\]$)/i.test(host)) return "a loopback address";
  if (/^(0\.|\[::\]$)/.test(host)) return "an unspecified address";
  if (/^(169\.254\.|\[fe80:)/i.test(host)) return "a link-local address";
  return "";
}

const text = (s: string) => new TextEncoder().encode(s);

/** The daemon's clip: at most 80 bytes, then an ellipsis. */
function clip(s: string): string {
  const b = text(s);
  return b.length > 80 ? new TextDecoder().decode(b.subarray(0, 80)) + "…" : s;
}

/** The daemon's token: an HTTP token (a method or a header name). */
const token = (s: string) => /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/.test(s);

const refusedHeaders = ["cookie", "cookie2", "origin", "host", "content-length", "connection", "transfer-encoding", "te", "trailer", "upgrade", "keep-alive", "expect"];

export async function mockProxyFetch(req: { url: string; method: string; headers: Record<string, string>; body: Uint8Array; timeoutMs: number }, signal: AbortSignal) {
  let u: URL;
  try {
    u = new URL(req.url);
  } catch {
    throw new ConnectError(`${goQuote(clip(req.url))} is not an absolute http or https URL`, Code.InvalidArgument);
  }
  if (!u.host) throw new ConnectError(`${goQuote(clip(req.url))} is not an absolute http or https URL`, Code.InvalidArgument);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new ConnectError(`only http and https URLs are fetched, not ${u.protocol}`, Code.InvalidArgument);
  if (u.username || u.password) throw new ConnectError(`a URL with a user or password (${u.host}); send credentials in a header`, Code.InvalidArgument);
  const method = req.method.toUpperCase() || "GET";
  if (!token(method)) throw new ConnectError(`${goQuote(clip(req.method))} is not an HTTP method`, Code.InvalidArgument);
  if (req.body.length > 1 << 20) throw new ConnectError(`the request body is ${String(req.body.length)} bytes; ${String(1 << 20)} at most (1 MiB)`, Code.InvalidArgument);
  if (req.body.length > 0 && (method === "GET" || method === "HEAD")) throw new ConnectError(`a ${method} request has no body`, Code.InvalidArgument);
  for (const [k, v] of Object.entries(req.headers)) {
    const name = k.toLowerCase();
    if (!token(k)) throw new ConnectError(`${goQuote(clip(k))} is not a header name`, Code.InvalidArgument);
    if (/[\r\n\0]/.test(v)) throw new ConnectError(`the ${k} header's value has a line break`, Code.InvalidArgument);
    if (refusedHeaders.includes(name) || name.startsWith("proxy-")) throw new ConnectError(`the ${k} header is not sent (no cookies, no Origin; the daemon sets the rest)`, Code.InvalidArgument);
  }
  const why = refusal(u.hostname);
  if (why) throw new ConnectError(`${u.hostname} is ${why} (${u.hostname}), which a page may not reach`, Code.InvalidArgument);
  const f: MockFetch = { url: req.url, method, headers: { ...req.headers }, aborted: false };
  fetches.push(f);
  if (u.host !== "upstream.test") throw new ConnectError(`${f.method} ${u.host} failed: the mock reaches no network`, Code.Unavailable);
  if (u.pathname === "/slow") {
    return new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        f.aborted = true;
        reject(new Error("the request was cancelled"));
      });
    });
  }
  const auth = Object.entries(req.headers).find(([k]) => k.toLowerCase() === "authorization")?.[1];
  const json = { "content-type": "application/json" };
  if (auth !== "Bearer good") {
    return { status: 401, statusText: "Unauthorized", headers: json, body: text('{"error":"bad token"}'), url: req.url };
  }
  const issues = [
    { id: "ENG-1", title: "Flaky login test" },
    { id: "ENG-2", title: "Search is slow" },
    { id: "ENG-3", title: "Dark mode contrast" },
  ];
  return { status: 200, statusText: "OK", headers: json, body: text(JSON.stringify(issues)), url: req.url };
}

/** The requests the mock was asked to make (GET /__mock/fetches). */
export function mockFetches(): readonly MockFetch[] {
  return fetches;
}

export function resetFetches(): void {
  fetches.length = 0;
}
