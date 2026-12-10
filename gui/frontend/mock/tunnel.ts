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
import { request, type IncomingHttpHeaders, type Server } from "node:http";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import type { DescService } from "@bufbuild/protobuf";
import { allowedHost, allowedOrigin } from "./origin";

const PREFIX = "/stream/";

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
function refuse(socket: import("node:stream").Duplex, status: number, text: string): void {
  const reason = { 403: "Forbidden", 404: "Not Found", 421: "Misdirected Request" }[status] ?? "";
  socket.end(`HTTP/1.1 ${String(status)} ${reason}\r\nContent-Type: text/plain; charset=utf-8\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\nContent-Length: ${String(Buffer.byteLength(text))}\r\n\r\n${text}`);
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
    const { pathname, search } = new URL(req.url ?? "/", "http://mock");
    if (!pathname.startsWith(PREFIX)) {
      socket.destroy();
      return;
    }
    // loopbackHost wraps the tunnel too: a Host that is not a loopback name with this port is 421.
    if (!allowedHost(req.headers.host, port)) {
      refuse(socket, 421, "misdirected request\n");
      return;
    }
    // Origin next, needing no token: a WebSocket is exempt from CORS.
    const origins = req.headersDistinct.origin ?? [];
    const origin = origins[0] ?? "";
    if (origins.length !== 1 || !allowedOrigin(origin, pagesPort())) {
      refuse(socket, 403, "forbidden origin\n");
      return;
    }
    const raw = (req.url ?? "").split("?")[0] ?? "";
    const proc = pathname.slice(PREFIX.length - 1);
    void streaming.then((procs) => {
      // Only a server-streaming procedure, named plainly: no query, nothing percent-encoded.
      if (search !== "" || raw !== pathname || raw.includes("%") || !procs.has(proc)) {
        refuse(socket, 404, "404 page not found\n");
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
