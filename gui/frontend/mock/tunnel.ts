/**
 * The WebSocket tunnel at /stream/<procedure>, like the daemon's (internal/wstunnel, whose
 * package comment has the wire). The daemon replays a call through its handlers; this replays
 * it as a real request to the mock's own port, so every route, /__mock/streams and the bearer
 * check apply unchanged.
 *
 * Before the upgrade, as the daemon: exactly one Origin, one the API allows (mock/origin.ts),
 * else 403; a server-streaming procedure the generated code declares, with no query or
 * escapes, else 404. Then the head (text) and the body (binary) within 5 s and 64 KiB, else
 * the socket closes 1008; only Connect's headers and the token are forwarded, and Origin is
 * the upgrade's. Past the body a count ("1048576") moves the window (8 MiB uncounted at
 * most); anything else is the client's close, which cancels the call. A failed write closes
 * 1013.
 */
import { readdirSync } from "node:fs";
import { request, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import type { DescService } from "@bufbuild/protobuf";
import { goQuote } from "./invoke";
import { allowedHost, allowedOrigin } from "./origin";

export const TUNNEL_PREFIX = "/stream/";
const PREFIX = TUNNEL_PREFIX;

/** websocket.StatusPolicyViolation, which the daemon answers a bad opening frame with. */
const BAD_REQUEST = 1008;
/** websocket.StatusTryAgainLater: a write failed. */
const WRITE_FAILED = 1013;
/** readLimit. */
const READ_LIMIT = 64 << 10;
/** defaultFirstFrameTimeout. */
const FIRST_FRAME_MS = 5000;
/** defaultWindow. */
const WINDOW = 8 << 20;

/** The forwarded head headers, by their lower-case name (http.CanonicalHeaderKey's keys). */
const FORWARDED: Record<string, string> = {
  authorization: "Authorization",
  "content-type": "Content-Type",
  "connect-protocol-version": "Connect-Protocol-Version",
  "connect-timeout-ms": "Connect-Timeout-Ms",
  "connect-accept-encoding": "Connect-Accept-Encoding",
  "connect-content-encoding": "Connect-Content-Encoding",
};

/** Response headers the daemon's handler never sets: the transport's, and the API's CORS (the tunnel calls past it). */
const NOT_IN_HEAD = new Set(["connection", "keep-alive", "transfer-encoding", "date", "vary", "access-control-allow-origin", "access-control-expose-headers"]);

/** Every server-streaming procedure the generated code declares (protoregistry.GlobalFiles), as /<service>/<Method>. */
const streaming: Promise<Set<string>> = (async () => {
  const dir = new URL("../src/gen/codefoundry/v1/", import.meta.url);
  const out = new Set<string>();
  for (const f of readdirSync(dir)) {
    if (!f.endsWith("_pb.ts")) continue;
    const mod = (await import(new URL(f, dir).href)) as Record<string, unknown>;
    for (const v of Object.values(mod)) {
      const s = v as Partial<DescService> | undefined;
      if (s?.kind !== "service" || !s.methods) continue;
      for (const m of s.methods) if (m.methodKind === "server_streaming") out.add(`/${s.typeName ?? ""}/${m.name}`);
    }
  }
  return out;
})();

function flatHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !NOT_IN_HEAD.has(k)).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v ?? "")]));
}

/** allowedHeaders: the head's forwarded headers; two spellings of one name are refused. */
function allowedHeaders(input: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input)) {
    const name = FORWARDED[k.toLowerCase()];
    if (!name) continue;
    if (name in out || typeof v !== "string") throw new Error("malformed tunnel request");
    out[name] = v;
  }
  return out;
}

/** http.Error / http.NotFound on a socket that has not been upgraded. */
function refuse(socket: import("node:stream").Duplex, status: number, text: string, extra: Record<string, string> = {}): void {
  const reason = { 400: "Bad Request", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 421: "Misdirected Request", 426: "Upgrade Required" }[status] ?? "";
  const more = Object.entries(extra)
    .map(([k, v]) => `${k}: ${v}\r\n`)
    .join("");
  socket.end(`HTTP/1.1 ${String(status)} ${reason}\r\n${more}Content-Type: text/plain; charset=utf-8\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\nContent-Length: ${String(Buffer.byteLength(text))}\r\n\r\n${text}`);
}

/** A refusal before the upgrade: the status, the body (http.Error's, with its newline) and any headers it sets. */
interface Refusal {
  status: number;
  text: string;
  headers?: Record<string, string>;
}

/** headerContainsTokenIgnoreCase. */
function hasToken(req: IncomingMessage, name: string, token: string): boolean {
  return (req.headersDistinct[name] ?? []).some((v) => v.split(",").some((t) => t.trim().toLowerCase() === token));
}

/** The websocket library's verifyClientRequest (coder/websocket accept.go), which Accept answers with http.Error. */
function verifyClientRequest(req: IncomingMessage): Refusal | undefined {
  const upgrade = { Connection: "Upgrade", Upgrade: "websocket" };
  if (!hasToken(req, "connection", "upgrade")) return { status: 426, text: `WebSocket protocol violation: Connection header ${goQuote(req.headersDistinct.connection?.[0] ?? "")} does not contain Upgrade\n`, headers: upgrade };
  if (!hasToken(req, "upgrade", "websocket")) return { status: 426, text: `WebSocket protocol violation: Upgrade header ${goQuote(req.headersDistinct.upgrade?.[0] ?? "")} does not contain websocket\n`, headers: upgrade };
  if (req.method !== "GET") return { status: 405, text: `WebSocket protocol violation: handshake request method is not GET but ${goQuote(req.method ?? "")}\n` };
  const version = req.headersDistinct["sec-websocket-version"]?.[0] ?? "";
  if (version !== "13") return { status: 400, text: `unsupported WebSocket protocol version (only 13 is supported): ${goQuote(version)}\n`, headers: { "Sec-WebSocket-Version": "13" } };
  const keys = req.headersDistinct["sec-websocket-key"] ?? [];
  if (keys.length === 0) return { status: 400, text: "WebSocket protocol violation: missing Sec-WebSocket-Key\n" };
  if (keys.length > 1) return { status: 400, text: "WebSocket protocol violation: multiple Sec-WebSocket-Key headers\n" };
  const key = (keys[0] ?? "").trim();
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(key) || key.length % 4 !== 0 || Buffer.from(key, "base64").length !== 16) {
    return { status: 400, text: `WebSocket protocol violation: invalid Sec-WebSocket-Key ${goQuote(key)}, must be a 16 byte base64 encoded string\n` };
  }
  return undefined;
}

/**
 * Tunnel.ServeHTTP's checks, in its order, for a request under /stream/: one allowed Origin
 * (403), a server-streaming procedure named plainly (404), then the library's handshake
 * checks. undefined: the request may be upgraded.
 */
async function check(req: IncomingMessage, pagesPort: number): Promise<Refusal | undefined> {
  const origins = req.headersDistinct.origin ?? [];
  if (origins.length !== 1 || !allowedOrigin(origins[0] ?? "", pagesPort)) return { status: 403, text: "forbidden origin\n" };
  const { pathname, search } = new URL(req.url ?? "/", "http://mock");
  const raw = (req.url ?? "").split("?")[0] ?? "";
  const procs = await streaming;
  // Only a server-streaming procedure, named plainly: no query, nothing percent-encoded.
  if (search !== "" || raw !== pathname || raw.includes("%") || !procs.has(pathname.slice(PREFIX.length - 1))) return { status: 404, text: "404 page not found\n" };
  return verifyClientRequest(req);
}

/**
 * A request under /stream/ that Node did not hand over as an upgrade (no `Upgrade`): the
 * daemon's mux gives it to the tunnel all the same, which refuses it as its checks say.
 */
export function tunnelRequest(req: IncomingMessage, res: ServerResponse, pagesPort: number): void {
  void check(req, pagesPort).then((r) => {
    const out = r ?? { status: 426, text: "WebSocket protocol violation: Connection header \"\" does not contain Upgrade\n", headers: { Connection: "Upgrade", Upgrade: "websocket" } };
    res.writeHead(out.status, { ...out.headers, "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });
    res.end(out.text);
  });
}

/** Sends one call to the mock and its answer down the socket. */
function replay(ws: WebSocket, port: number, path: string, origin: string, headers: Record<string, string>, body: Buffer): void {
  const call = request({ host: "127.0.0.1", port, path, method: "POST", headers: { ...headers, Origin: origin }, agent: false });
  let sent = 0;
  let acked = 0;
  let res: import("node:http").IncomingMessage | undefined;
  let failed = false;
  const fail = () => {
    if (failed) return;
    failed = true;
    call.destroy();
    ws.close(WRITE_FAILED);
  };
  const send = (data: string | Buffer, binary: boolean) => {
    ws.send(data, { binary }, (err) => {
      if (err) fail();
    });
  };
  call.on("error", () => {
    ws.terminate();
  });
  call.on("response", (r) => {
    res = r;
    send(JSON.stringify({ status: r.statusCode, headers: flatHeaders(r.headers), counts: true }), false);
    r.on("data", (chunk: Buffer) => {
      sent += chunk.length;
      send(chunk, true);
      // The window: a client that stops counting stops the stream.
      if (sent - acked >= WINDOW) r.pause();
    });
    r.on("end", () => {
      if (!failed) ws.close(1000);
    });
    r.on("error", () => {
      ws.terminate();
    });
  });
  // Past the body: a count moves the window; anything else is the client's close.
  ws.on("message", (data: RawData, binary: boolean) => {
    const text = binary ? "" : (data as Buffer).toString();
    const n = /^-?\d+$/.test(text) ? Number(text) : NaN;
    if (!binary && Number.isSafeInteger(n) && n >= acked && n <= sent) {
      acked = n;
      if (res?.isPaused() && sent - acked < WINDOW) res.resume();
      return;
    }
    call.destroy();
    ws.close(1000);
  });
  ws.on("close", () => {
    call.destroy();
  });
  call.end(body);
}

/** Serves the tunnel on `server`, which listens on `port` (the pages listener on `pagesPort()`). Returns what drops every open socket. */
export function serveTunnel(server: Server, port: number, pagesPort: () => number): () => void {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: READ_LIMIT });
  server.on("upgrade", (req, socket, head) => {
    const { pathname } = new URL(req.url ?? "/", "http://mock");
    if (!pathname.startsWith(PREFIX)) {
      socket.destroy();
      return;
    }
    // loopbackHost wraps the tunnel too: a Host that is not a loopback name with this port is 421.
    if (!allowedHost(req.headers.host, port)) {
      refuse(socket, 421, "misdirected request\n");
      return;
    }
    // Origin next, needing no token: a WebSocket is exempt from CORS; then the procedure and the handshake.
    const origin = req.headersDistinct.origin?.[0] ?? "";
    const proc = pathname.slice(PREFIX.length - 1);
    void check(req, pagesPort()).then((refused) => {
      if (refused) {
        refuse(socket, refused.status, refused.text, refused.headers);
        return;
      }
      sockets.handleUpgrade(req, socket, head, (ws) => {
        // An unhandled "error" would end the mock, and with it a worker's whole run.
        ws.on("error", () => {
          ws.terminate();
        });
        const late = setTimeout(() => {
          ws.close(BAD_REQUEST, "bad request");
        }, FIRST_FRAME_MS);
        // A text head, then a binary body, or the socket closes, as in the daemon's readRequest.
        ws.once("message", (first: RawData, firstBinary: boolean) => {
          let headers: Record<string, string>;
          try {
            if (firstBinary) throw new Error("a binary head");
            const parsed = JSON.parse((first as Buffer).toString()) as { headers?: Record<string, unknown> };
            headers = allowedHeaders(parsed.headers ?? {});
          } catch {
            clearTimeout(late);
            ws.close(BAD_REQUEST, "bad request");
            return;
          }
          ws.once("message", (body: RawData, bodyBinary: boolean) => {
            clearTimeout(late);
            if (!bodyBinary) {
              ws.close(BAD_REQUEST, "bad request");
              return;
            }
            replay(ws, port, proc, origin, headers, body as Buffer);
          });
        });
        ws.on("close", () => {
          clearTimeout(late);
        });
      });
    });
  });
  return () => {
    for (const ws of sockets.clients) ws.terminate();
  };
}
