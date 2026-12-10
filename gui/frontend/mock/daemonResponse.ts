/**
 * An RPC's response as connect-go's handler writes it where connect-node's differs (both
 * serve the Connect, gRPC and gRPC-Web protocols; the mock's server.ts sets connect-node to
 * the daemon's one compression, gzip, at any size):
 *
 * - every response advertises gzip: Accept-Encoding (Connect unary), Connect-Accept-Encoding
 *   (Connect streams), Grpc-Accept-Encoding (gRPC and gRPC-Web);
 * - the Content-Type is the request's, canonicalized (canonicalizeContentType): "application/grpc"
 *   stays without "+proto", a charset parameter stays;
 * - a Connect unary error is never compressed;
 * - a gRPC grpc-message is percent-encoded only outside printable ASCII (grpcPercentEncode);
 * - a gRPC-Web error with nothing written yet goes as headers alone ("trailers-only"), and a
 *   trailers frame is compressed like the messages;
 * - an unsupported Content-Type's 415 lists the accepted ones (Accept-Post);
 * - a request's unknown compression leaves the response's encoding header empty.
 */
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { gunzipSync, gzipSync } from "node:zlib";

/** The Content-Types connect-go's handlers accept, for a 415's Accept-Post. */
const ACCEPT_POST =
  "application/grpc, application/grpc+json, application/grpc+json; charset=utf-8, application/grpc+proto, application/grpc-web, application/grpc-web+json, application/grpc-web+json; charset=utf-8, application/grpc-web+proto, application/json, application/json; charset=utf-8, application/proto";

export type Protocol = "connect" | "connect-stream" | "grpc" | "grpc-web" | "";

/** Which protocol a request's Content-Type speaks. */
export function protocolOf(contentType: string): Protocol {
  const t = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (t === "application/json" || t === "application/proto") return "connect";
  if (t.startsWith("application/connect+")) return "connect-stream";
  if (t.startsWith("application/grpc-web")) return "grpc-web";
  if (t.startsWith("application/grpc")) return "grpc";
  return "";
}

/** canonicalizeContentType: as sent when it is lower-case letters, ".+-" and one slash; else mime's parse and format, the charset lower-cased. */
export function canonicalContentType(ct: string): string {
  if (/^[a-z.+-]*\/[a-z.+-]*$/.test(ct)) return ct;
  const parts = ct.split(";");
  const base = (parts[0] ?? "").trim().toLowerCase();
  if (!/^[!#$%&'*+.^_`|~0-9a-z-]+\/[!#$%&'*+.^_`|~0-9a-z-]+$/.test(base)) return ct;
  const params: [string, string][] = [];
  for (const p of parts.slice(1)) {
    if (p.trim() === "") continue;
    const eq = p.indexOf("=");
    if (eq < 0) return ct;
    const k = p.slice(0, eq).trim().toLowerCase();
    let v = p.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    params.push([k, k === "charset" ? v.toLowerCase() : v]);
  }
  params.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return [base, ...params.map(([k, v]) => `${k}=${/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(v) ? v : `"${v.replace(/(["\\])/g, "\\$1")}"`}`)].join("; ");
}

/** compressionNegotiate's answer for the response: gzip when the accept header lists it. */
export function acceptsGzip(accept: string | undefined): boolean {
  return (accept ?? "").split(",").some((n) => n.trim() === "gzip");
}

/** grpcPercentEncode of a message connect-es wrote with encodeURIComponent. */
function grpcMessage(encoded: string): string {
  let msg: string;
  try {
    msg = decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
  let out = "";
  for (const b of Buffer.from(msg)) out += b < 0x20 || b > 0x7e || b === 0x25 ? `%${b.toString(16).toUpperCase().padStart(2, "0")}` : String.fromCharCode(b);
  return out;
}

function header(headers: OutgoingHttpHeaders, name: string): string | undefined {
  const k = Object.keys(headers).find((x) => x.toLowerCase() === name);
  const v = k === undefined ? undefined : headers[k];
  return v === undefined ? undefined : String(v);
}

function setHeader(headers: OutgoingHttpHeaders, name: string, value: string | undefined): void {
  for (const k of Object.keys(headers)) if (k.toLowerCase() === name) Reflect.deleteProperty(headers, k);
  if (value !== undefined) headers[name] = value;
}

/** A gRPC-Web trailers frame's body (gunzipped when its flags say so): its lines, the grpc-message re-encoded. */
function webTrailers(body: Buffer, flags = 0x80): Buffer {
  const text = (flags & 1 ? gunzipSync(body) : body)
    .toString("latin1")
    .split("\r\n")
    .map((l) => (l.startsWith("grpc-message: ") ? `grpc-message: ${grpcMessage(l.slice(14))}` : l))
    .join("\r\n");
  return Buffer.from(text, "latin1");
}

/** The headers a stream's head carries before its first message (mock/requestBody.ts flushes it). */
export function streamHead(req: IncomingMessage): OutgoingHttpHeaders {
  const ct = req.headers["content-type"] ?? "";
  const h: OutgoingHttpHeaders = { "Content-Type": canonicalContentType(ct), "Connect-Accept-Encoding": "gzip" };
  if (acceptsGzip(req.headers["connect-accept-encoding"] as string | undefined)) h["Connect-Content-Encoding"] = "gzip";
  return h;
}

/** A Connect stream's end-stream envelope, compressed when the client accepts gzip. */
export function endStream(req: IncomingMessage, json: string): Buffer {
  let data = Buffer.from(json);
  let flags = 2;
  if (acceptsGzip(req.headers["connect-accept-encoding"] as string | undefined)) {
    data = gzipSync(data);
    flags |= 1;
  }
  const env = Buffer.alloc(5);
  env[0] = flags;
  env.writeUInt32BE(data.length, 1);
  return Buffer.concat([env, data]);
}

/** Makes res write what connect-node gives it as connect-go would. */
export function asDaemonResponse(req: IncomingMessage, res: ServerResponse): void {
  const ct = req.headers["content-type"] ?? "";
  const proto = protocolOf(ct);
  const writeHead = res.writeHead.bind(res) as (status: number, headers?: OutgoingHttpHeaders) => ServerResponse;
  const write = res.write.bind(res) as (chunk: Buffer, ...rest: unknown[]) => boolean;
  const end = res.end.bind(res) as (chunk?: Buffer) => ServerResponse;
  const encodingHeader = proto === "connect" ? "content-encoding" : proto === "connect-stream" ? "connect-content-encoding" : "grpc-encoding";
  const requested = req.headers[encodingHeader] as string | undefined;
  const fix = (status: number, headers: OutgoingHttpHeaders): OutgoingHttpHeaders => {
    const h = { ...headers };
    if (status === 415) {
      setHeader(h, "accept-post", ACCEPT_POST);
      setHeader(h, "content-length", "0");
      return h;
    }
    if (proto === "") return h;
    const accept = proto === "connect" ? "accept-encoding" : proto === "connect-stream" ? "connect-accept-encoding" : "grpc-accept-encoding";
    setHeader(h, accept, "gzip");
    if (!(proto === "connect" && status !== 200)) setHeader(h, "content-type", canonicalContentType(ct));
    if (requested !== undefined && requested !== "gzip" && requested !== "identity") setHeader(h, proto === "connect" ? "content-encoding" : encodingHeader, proto === "connect" ? undefined : "");
    return h;
  };
  // A unary Connect error: connect-go never compresses it, connect-node does.
  let unaryError: { status: number; headers: OutgoingHttpHeaders; chunks: Buffer[] } | null = null;
  // gRPC-Web: the head waits for the first frame (a trailers frame first is a trailers-only answer).
  let webHead: { status: number; headers: OutgoingHttpHeaders } | null = null;
  const webGzip = proto === "grpc-web" && acceptsGzip(req.headers["grpc-accept-encoding"] as string | undefined);
  res.writeHead = (status: number, ...rest: unknown[]) => {
    // connect-node calls writeHead again at the end while the held head is unsent.
    if (unaryError || webHead) return res;
    const headers = (rest.find((r) => typeof r === "object" && r !== null) ?? {}) as OutgoingHttpHeaders;
    const h = fix(status, headers);
    if (proto === "connect" && status !== 200 && header(h, "content-encoding") === "gzip") {
      setHeader(h, "content-encoding", undefined);
      unaryError = { status, headers: h, chunks: [] };
      return res;
    }
    if (proto === "grpc-web") {
      webHead = { status, headers: h };
      return res;
    }
    return writeHead(status, h);
  };
  const webFrames = (chunk: Buffer): Buffer => {
    // Each trailers frame (flag 0x80) re-encoded, and compressed when the messages are.
    const out: Buffer[] = [];
    for (let i = 0; i + 5 <= chunk.length; ) {
      const flags = chunk[i] ?? 0;
      const size = chunk.readUInt32BE(i + 1);
      let data = chunk.subarray(i + 5, i + 5 + size);
      let f = flags;
      if (flags & 0x80) {
        data = webTrailers(data, flags);
        f &= ~1;
        if (webGzip) {
          data = gzipSync(data);
          f |= 1;
        }
      }
      const env = Buffer.alloc(5);
      env[0] = f;
      env.writeUInt32BE(data.length, 1);
      out.push(env, data);
      i += 5 + size;
    }
    return Buffer.concat(out);
  };
  const webFirst = (chunk: Buffer | undefined): Buffer | undefined => {
    const head = webHead;
    if (!head) return chunk;
    webHead = null;
    if (chunk && chunk.length >= 5 && (chunk[0] ?? 0) & 0x80 && chunk.length === 5 + chunk.readUInt32BE(1)) {
      // Trailers-only: the status as headers, no body.
      for (const line of webTrailers(chunk.subarray(5), chunk[0]).toString("latin1").split("\r\n")) {
        const i = line.indexOf(": ");
        if (i > 0) head.headers[line.slice(0, i)] = line.slice(i + 2);
      }
      writeHead(head.status, head.headers);
      return Buffer.alloc(0);
    }
    writeHead(head.status, head.headers);
    return chunk && webFrames(chunk);
  };
  res.write = ((chunk: Buffer, ...rest: unknown[]) => {
    if (unaryError) {
      unaryError.chunks.push(Buffer.from(chunk));
      const cb = rest.find((r) => typeof r === "function") as (() => void) | undefined;
      cb?.();
      return true;
    }
    if (proto === "grpc-web") {
      const first = webHead !== null;
      const out = first ? webFirst(Buffer.from(chunk)) : webFrames(Buffer.from(chunk));
      if (!out || out.length === 0) {
        const cb = rest.find((r) => typeof r === "function") as (() => void) | undefined;
        cb?.();
        return true;
      }
      return write(out, ...rest);
    }
    return write(chunk, ...rest);
  }) as typeof res.write;
  res.end = ((...args: unknown[]) => {
    const chunk = args.find((a): a is Uint8Array | string => a instanceof Uint8Array || typeof a === "string");
    const fn = args.find((a) => typeof a === "function") as (() => void) | undefined;
    if (unaryError) {
      const e = unaryError;
      unaryError = null;
      if (chunk !== undefined) e.chunks.push(Buffer.from(chunk));
      let body = Buffer.concat(e.chunks);
      try {
        body = gunzipSync(body);
      } catch {
        // Not compressed after all.
      }
      setHeader(e.headers, "content-length", String(body.length));
      writeHead(e.status, e.headers);
      return end(body).once("finish", () => fn?.());
    }
    if (proto === "grpc-web") {
      const buf = chunk === undefined ? undefined : Buffer.from(chunk);
      const out = webHead !== null ? webFirst(buf) : buf && webFrames(buf);
      return end(out && out.length > 0 ? out : undefined).once("finish", () => fn?.());
    }
    return (end as (...a: unknown[]) => ServerResponse)(...args);
  }) as typeof res.end;
  if (proto === "grpc") {
    const addTrailers = res.addTrailers.bind(res);
    res.addTrailers = (headers) => {
      const h = { ...(headers as Record<string, string>) };
      for (const k of Object.keys(h)) if (k.toLowerCase() === "grpc-message" && h[k] !== undefined) h[k] = grpcMessage(h[k]);
      addTrailers(h);
    };
  }
}
