/**
 * The WebSocket tunnel at /stream/<procedure>, like the daemon's (internal/wstunnel, whose
 * package comment has the wire). The daemon replays a call through its handlers; this replays
 * it as a real request to the mock's own port, so every route, /__mock/streams and the bearer
 * check apply unchanged.
 *
 * Before the upgrade, as the daemon: exactly one Origin, one the API allows (mock/origin.ts),
 * else 403; a server-streaming procedure the generated code declares, with no query or
 * escapes, else 404; then the WebSocket handshake as coder/websocket checks it (426, 405 or
 * 400 with its words). A request under /stream/ that is no upgrade gets the same answers
 * (streamRefusal, from the mock's request handler); an upgrade anywhere else is plain HTTP
 * (tunnelUpgrade turns it away from the upgrade event). Then the head (text) and the body (binary) within 5 s and 64 KiB, else
 * the socket closes 1008; only Connect's headers and the token are forwarded, and Origin is
 * the upgrade's. Past the body a count ("1048576") moves the window (8 MiB uncounted at
 * most); anything else is the client's close, which cancels the call. A failed write closes
 * 1013.
 *
 * A socket at /stream/ alone waits for its stream: its head names the procedure (the same
 * check as a path) and may come up to a minute later, then the body within 5 s. A head that
 * names one on any other socket is a bad request. At most 32 wait at once; past that, 503.
 */
import { request, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { allowedHost, allowedOrigin } from "./origin";
import { procedures } from "./procedures";

const PREFIX = "/stream/";

/** websocket.StatusPolicyViolation, which the daemon answers a bad opening frame with. */
const BAD_REQUEST = 1008;
/** websocket.StatusTryAgainLater: a write failed. */
const WRITE_FAILED = 1013;
/** readLimit: each message but the request's body. */
const READ_LIMIT = 64 << 10;
/** bodyLimit: a trusted page's action carries its text, a file.write a file's. */
const BODY_LIMIT = 512 << 10;
/** websocket.StatusMessageTooBig, which a message past its limit closes the socket with. */
const TOO_BIG = 1009;
/** defaultFirstFrameTimeout. */
const FIRST_FRAME_MS = 5000;
/** defaultWaitingTimeout. */
const WAITING_MS = 60_000;
/** defaultMaxWaiting. */
const MAX_WAITING = 32;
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
const streaming: Promise<Set<string>> = procedures.then((all) => new Set([...all].filter(([, m]) => m.methodKind === "server_streaming").map(([path]) => path)));

/** A refusal before the upgrade, as Go's http.Error writes it. */
interface Refusal {
  status: number;
  text: string;
  headers?: Record<string, string>;
}

/** Go's %q of a header value. */
function quote(v: string): string {
  const named: Record<string, string> = { "\x07": "\\a", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t", "\v": "\\v" };
  // oxlint-disable-next-line no-control-regex
  return `"${v.replace(/["\\]/g, "\\$&").replace(/[\u0000-\u001f\u007f]/g, (c) => named[c] ?? `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`)}"`;
}

/** headerTokens: every comma-separated token of a header's values. */
function tokens(req: IncomingMessage, name: string): string[] {
  return (req.headersDistinct[name] ?? []).flatMap((v) => v.trim().split(",").map((t) => t.trim()));
}

/** coder/websocket's verifyClientRequest. */
function handshakeRefusal(req: IncomingMessage): Refusal | undefined {
  const upgrade = { Connection: "Upgrade", Upgrade: "websocket" };
  const first = (name: string) => req.headersDistinct[name]?.[0] ?? "";
  if (req.httpVersionMajor < 1 || (req.httpVersionMajor === 1 && req.httpVersionMinor < 1)) return { status: 426, text: `WebSocket protocol violation: handshake request must be at least HTTP/1.1: ${quote(`HTTP/${req.httpVersion}`)}` };
  if (!tokens(req, "connection").some((t) => t.toLowerCase() === "upgrade")) return { status: 426, text: `WebSocket protocol violation: Connection header ${quote(first("connection"))} does not contain Upgrade`, headers: upgrade };
  if (!tokens(req, "upgrade").some((t) => t.toLowerCase() === "websocket")) return { status: 426, text: `WebSocket protocol violation: Upgrade header ${quote(first("upgrade"))} does not contain websocket`, headers: upgrade };
  if (req.method !== "GET") return { status: 405, text: `WebSocket protocol violation: handshake request method is not GET but ${quote(req.method ?? "")}` };
  if (first("sec-websocket-version") !== "13") return { status: 400, text: `unsupported WebSocket protocol version (only 13 is supported): ${quote(first("sec-websocket-version"))}`, headers: { "Sec-WebSocket-Version": "13" } };
  const keys = req.headersDistinct["sec-websocket-key"] ?? [];
  if (keys.length === 0) return { status: 400, text: "WebSocket protocol violation: missing Sec-WebSocket-Key" };
  if (keys.length > 1) return { status: 400, text: "WebSocket protocol violation: multiple Sec-WebSocket-Key headers" };
  const key = (keys[0] ?? "").trim();
  if (!/^[A-Za-z0-9+/]{22}==$/.test(key)) return { status: 400, text: `WebSocket protocol violation: invalid Sec-WebSocket-Key ${quote(key)}, must be a 16 byte base64 encoded string` };
  return undefined;
}

/** The tunnel's checks before an upgrade (Tunnel.ServeHTTP up to websocket.Accept); undefined when it may upgrade. */
async function gate(req: IncomingMessage, pagesPort: number): Promise<Refusal | undefined> {
  // Origin first, needing no token: a WebSocket is exempt from CORS.
  const origins = req.headersDistinct.origin ?? [];
  if (origins.length !== 1 || !allowedOrigin(origins[0] ?? "", pagesPort)) return { status: 403, text: "forbidden origin" };
  // Only a server-streaming procedure, named plainly: no query, nothing percent-encoded.
  const { pathname, search } = new URL(req.url ?? "/", "http://mock");
  const raw = (req.url ?? "").split("?")[0] ?? "";
  const waits = raw === PREFIX && !(req.url ?? "").includes("?");
  if (!waits && (search !== "" || raw !== pathname || raw.includes("%") || !(await isStream(pathname.slice(PREFIX.length - 1))))) return { status: 404, text: "404 page not found" };
  return handshakeRefusal(req);
}

/** serverStream: whether path (/<service>/<Method>) is a server-streaming procedure, from a path or a waiting socket's head. */
async function isStream(path: string): Promise<boolean> {
  return (await streaming).has(path);
}

/** The server's shouldUpgradeCallback: only the tunnel's path upgrades; any other upgrade request is plain HTTP, as on the daemon. */
export function tunnelUpgrade(req: IncomingMessage): boolean {
  return new URL(req.url ?? "/", "http://mock").pathname.startsWith(PREFIX);
}

/** Answers a request under /stream/ that is no upgrade, as the tunnel's handler does. */
export async function streamRefusal(req: IncomingMessage, res: ServerResponse, pagesPort: number): Promise<void> {
  const refused = (await gate(req, pagesPort)) ?? { status: 426, text: "WebSocket protocol violation: not an upgrade" };
  res.writeHead(refused.status, { ...refused.headers, "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });
  res.end(`${refused.text}\n`);
}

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
function refuse(socket: import("node:stream").Duplex, status: number, text: string, headers: Record<string, string> = {}): void {
  const reason = { 400: "Bad Request", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 421: "Misdirected Request", 426: "Upgrade Required", 503: "Service Unavailable" }[status] ?? "";
  const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("");
  socket.end(`HTTP/1.1 ${String(status)} ${reason}\r\n${extra}Content-Type: text/plain; charset=utf-8\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\nContent-Length: ${String(Buffer.byteLength(text))}\r\n\r\n${text}`);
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
    if (tooBig(ws, data)) {
      call.destroy();
      return;
    }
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

/** Closes the socket as the daemon's read limit does, for a message other than the body past READ_LIMIT. */
function tooBig(ws: WebSocket, data: RawData): boolean {
  const n = Array.isArray(data) ? data.reduce((sum, b) => sum + b.length, 0) : data instanceof ArrayBuffer ? data.byteLength : data.length;
  if (n <= READ_LIMIT) return false;
  ws.close(TOO_BIG, `read limited at ${String(READ_LIMIT + 1)} bytes`);
  return true;
}

/** Serves the tunnel on `server`, which listens on `port` (the pages listener on `pagesPort()`). Returns what drops every open socket. */
export function serveTunnel(server: Server, port: number, pagesPort: () => number): () => void {
  // The body's limit, and READ_LIMIT held to each other message by hand (tooBig).
  const sockets = new WebSocketServer({ noServer: true, maxPayload: BODY_LIMIT });
  let waitingNow = 0;
  server.on("upgrade", (req, socket, head) => {
    // loopbackHost wraps the tunnel too: a Host that is not a loopback name with this port is 421.
    if (!allowedHost(req.headers.host, port)) {
      refuse(socket, 421, "misdirected request\n");
      return;
    }
    const path = new URL(req.url ?? "/", "http://mock").pathname;
    const waits = path === PREFIX;
    const origin = req.headersDistinct.origin?.[0] ?? "";
    void gate(req, pagesPort()).then((refused) => {
      if (refused) {
        refuse(socket, refused.status, `${refused.text}\n`, refused.headers);
        return;
      }
      if (waits && waitingNow >= MAX_WAITING) {
        refuse(socket, 503, "too many waiting sockets\n");
        return;
      }
      if (waits) waitingNow++;
      let named = !waits;
      const stopWaiting = () => {
        if (!named) waitingNow--;
        named = true;
      };
      sockets.handleUpgrade(req, socket, head, (ws) => {
        // An unhandled "error" would end the mock, and with it a worker's whole run.
        ws.on("error", () => {
          ws.terminate();
        });
        let late = setTimeout(() => {
          ws.close(BAD_REQUEST, "bad request");
        }, waits ? WAITING_MS : FIRST_FRAME_MS);
        const bad = () => {
          clearTimeout(late);
          ws.close(BAD_REQUEST, "bad request");
        };
        // A text head, then a binary body, or the socket closes, as in the daemon's readHead and readBody.
        ws.once("message", (first: RawData, firstBinary: boolean) => {
          stopWaiting();
          if (tooBig(ws, first)) {
            clearTimeout(late);
            return;
          }
          let headers: Record<string, string>;
          let procedure: unknown;
          try {
            if (firstBinary) throw new Error("a binary head");
            const parsed = JSON.parse((first as Buffer).toString()) as { headers?: Record<string, unknown>; procedure?: unknown };
            headers = allowedHeaders(parsed.headers ?? {});
            procedure = parsed.procedure;
          } catch {
            bad();
            return;
          }
          // A waiting socket names its stream, and no other may.
          if ((procedure !== undefined) !== waits) {
            bad();
            return;
          }
          if (waits && typeof procedure !== "string") {
            bad();
            return;
          }
          const proc = waits ? "/" + String(procedure) : path.slice(PREFIX.length - 1);
          // The body may come in the same breath as the head: listen for it before the check.
          const known = waits ? isStream(proc) : Promise.resolve(true);
          void known.then((ok) => {
            if (!ok) bad();
          });
          if (waits) {
            clearTimeout(late);
            late = setTimeout(() => {
              ws.close(BAD_REQUEST, "bad request");
            }, FIRST_FRAME_MS);
          }
          ws.once("message", (body: RawData, bodyBinary: boolean) => {
            clearTimeout(late);
            if (!bodyBinary) {
              ws.close(BAD_REQUEST, "bad request");
              return;
            }
            void known.then((ok) => {
              if (ok) replay(ws, port, proc, origin, headers, body as Buffer);
            });
          });
        });
        ws.on("close", () => {
          stopWaiting();
          clearTimeout(late);
        });
      });
    });
  });
  return () => {
    for (const ws of sockets.clients) ws.terminate();
  };
}
