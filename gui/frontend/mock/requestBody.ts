/**
 * A request body checked as connect-go reads it, before connect-es does (whose decoder has
 * its own words): a unary JSON body through protojson (mock/protoJson.ts), with connect-go's
 * "unmarshal message: unmarshal into *codefoundryv1.<Request>: proto: …"; a zero-length one;
 * a binary one that does not parse; and a server stream's envelopes (incomplete, short,
 * compressed, unknown flags, none, more than one). A body that passes goes on to connect-es
 * unchanged. Compressed bodies (Content-Encoding) go on unchecked.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { fromBinary, type DescMessage } from "@bufbuild/protobuf";
import { PROTO_PREFIX, protoJsonError } from "./protoJson";
import { procedures } from "./procedures";

interface Refusal {
  code: string;
  message: string;
}

/** connect-go's codec error for a message it cannot unmarshal. */
function unmarshal(desc: DescMessage, err: string): Refusal {
  return { code: "invalid_argument", message: `unmarshal message: unmarshal into *codefoundryv1.${desc.name}: ${PROTO_PREFIX}${err}` };
}

/** One message's payload as the codec reads it; undefined when it decodes. */
function decode(desc: DescMessage, binary: boolean, data: Uint8Array): Refusal | undefined {
  if (binary) {
    try {
      fromBinary(desc, data);
      return undefined;
    } catch (err) {
      // protowire's UTF-8 check of a string field has its own words, without the "proto: " prefix.
      if (err instanceof Error && err.message.includes("not valid for encoding utf-8")) return { code: "invalid_argument", message: `unmarshal message: unmarshal into *codefoundryv1.${desc.name}: string field contains invalid UTF-8` };
      return unmarshal(desc, "cannot parse invalid wire-format data");
    }
  }
  const err = protoJsonError(desc, data);
  return err === undefined ? undefined : unmarshal(desc, err);
}

/** A unary body: a zero-length JSON body is refused before the decoder. */
function unaryRefusal(desc: DescMessage, binary: boolean, body: Uint8Array): Refusal | undefined {
  if (!binary && body.length === 0) return { code: "invalid_argument", message: "unmarshal message: zero-length payload is not a valid JSON object" };
  return decode(desc, binary, body);
}

/**
 * A server stream's request: exactly one enveloped message, read as connect-go's envelope
 * reader does. What passes is that message alone, enveloped again for connect-es (an empty
 * JSON payload, the empty message to connect-go, as {}).
 */
function streamRefusal(desc: DescMessage, binary: boolean, body: Uint8Array): Refusal | Buffer {
  let i = 0;
  let messages = 0;
  let message: Uint8Array = new Uint8Array();
  while (i < body.length) {
    if (body.length - i < 5) return { code: "invalid_argument", message: "protocol error: incomplete envelope: unexpected EOF" };
    const flags = body[i] ?? 0;
    const size = new DataView(body.buffer, body.byteOffset + i + 1, 4).getUint32(0);
    const got = Math.min(size, body.length - i - 5);
    if (got < size) return { code: "invalid_argument", message: `protocol error: promised ${String(size)} bytes in enveloped message, got ${String(got)} bytes` };
    const payload = body.subarray(i + 5, i + 5 + size);
    i += 5 + size;
    // The end-of-stream envelope ends the request.
    if (flags & 2) break;
    if (flags === 1) return { code: "internal", message: "protocol error: sent compressed message without compression support" };
    if (flags !== 0) return { code: "internal", message: `protocol error: invalid envelope flags ${String(flags)}` };
    messages++;
    if (messages > 1) return { code: "unimplemented", message: "unary request has multiple messages" };
    message = payload;
    // An empty payload is the empty message.
    if (payload.length > 0) {
      const refused = decode(desc, binary, payload);
      if (refused) return refused;
    }
  }
  if (messages === 0) return { code: "unimplemented", message: "unary request has zero messages" };
  const data = message.length === 0 && !binary ? Buffer.from("{}") : Buffer.from(message);
  const env = Buffer.alloc(5);
  env.writeUInt32BE(data.length, 1);
  return Buffer.concat([env, data]);
}

const HTTP_STATUS: Record<string, number> = { invalid_argument: 400, internal: 500, unimplemented: 501 };

async function readAll(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/**
 * Serves req with rpc once its body has passed connect-go's reading; a body that does not is
 * answered here, as connect-go answers it.
 */
export async function checkedRpc(req: IncomingMessage, res: ServerResponse, rpc: (req: IncomingMessage, res: ServerResponse) => void): Promise<void> {
  const path = new URL(req.url ?? "/", "http://mock").pathname;
  const method = req.method === "POST" ? (await procedures).get(path) : undefined;
  const type = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const stream = method?.methodKind === "server_streaming";
  const known = stream ? type === "application/connect+json" || type === "application/connect+proto" : type === "application/json" || type === "application/proto";
  const encoded = req.headers[stream ? "connect-content-encoding" : "content-encoding"] !== undefined;
  if (!method || !known || encoded || (method.methodKind !== "unary" && !stream)) {
    rpc(req, res);
    return;
  }
  let body: Buffer;
  try {
    body = await readAll(req);
  } catch {
    // The client went away before its body arrived: nothing to answer.
    res.destroy();
    return;
  }
  const binary = type.endsWith("proto");
  let refused: Refusal | undefined;
  if (stream) {
    const read = streamRefusal(method.input, binary, body);
    if (Buffer.isBuffer(read)) body = read;
    else refused = read;
  } else refused = unaryRefusal(method.input, binary, body);
  if (refused) {
    const json = JSON.stringify({ error: refused });
    if (stream) {
      const env = Buffer.alloc(5 + Buffer.byteLength(json));
      env[0] = 2;
      env.writeUInt32BE(Buffer.byteLength(json), 1);
      env.write(json, 5);
      res.writeHead(200, { "Content-Type": type });
      res.end(env);
    } else {
      res.writeHead(HTTP_STATUS[refused.code] ?? 500, { "Content-Type": "application/json" });
      res.end(JSON.stringify(refused));
    }
    return;
  }
  // The body again, for connect-es to read.
  const replay = body;
  Object.defineProperty(req, Symbol.asyncIterator, {
    value: function* () {
      if (replay.length > 0) yield replay;
    },
  });
  if (stream) {
    // connect-go sends a stream's head at once; connect-node only with its first message, so
    // a quiet stream would send nothing. The head is always 200 and the content type (errors
    // travel in the end-stream message, no handler sets a header, nothing is compressed), so
    // it goes now and connect-node's own writeHead becomes a no-op.
    res.writeHead(200, { "Content-Type": type });
    res.flushHeaders();
    res.writeHead = () => res;
  }
  rpc(req, res);
}
