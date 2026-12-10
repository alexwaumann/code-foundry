/**
 * Go's protojson.Unmarshal (DiscardUnknown, as connect-go's JSON codec runs it) as a check:
 * the error the daemon's decoder gives a request body, or undefined when it decodes. Ported
 * from google.golang.org/protobuf: internal/encoding/json (the tokenizer: what a token is,
 * the order rules, "syntax error (line L:C): …" with the column in code points) and
 * encoding/protojson's decode.go (fields by JSON or proto name, unknown ones skipped,
 * duplicates, null as unset, scalars by kind, maps, lists, oneofs, and the well-known types
 * the protos use: Timestamp, Duration, Struct, Value). Only the error matters here; the
 * mock decodes a body that passes with connect-es as before.
 *
 * protobuf-go prefixes its errors "proto:" and a space that is a no-break space or a plain
 * one depending on a hash of the daemon's binary (internal/detrand); the mock writes the
 * no-break space the release builds have shown.
 */
import { ScalarType, type DescField, type DescMessage } from "@bufbuild/protobuf";

export const PROTO_PREFIX = "proto: ";

/** Token kinds, as internal/encoding/json's bits. */
const K = {
  EOF: 1,
  Null: 2,
  Bool: 4,
  Number: 8,
  String: 16,
  Name: 32,
  ObjectOpen: 64,
  ObjectClose: 128,
  ArrayOpen: 256,
  ArrayClose: 512,
  Comma: 1024,
} as const;
const SCALAR = K.Null | K.Bool | K.Number | K.String;

interface Token {
  kind: number;
  pos: number;
  raw: Uint8Array;
  /** A string's or name's value. */
  str?: string;
  bool?: boolean;
}

/** A decode failure: the text after "proto: ". */
class ProtoJsonError extends Error {}

const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
const text = (b: Uint8Array) => utf8.decode(b);
const isDigit = (c: number | undefined) => c !== undefined && c >= 0x30 && c <= 0x39;
const isSpace = (c: number | undefined) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;

function isNotDelim(c: number | undefined): boolean {
  if (c === undefined) return false;
  const ch = String.fromCharCode(c);
  return /[-+._a-zA-Z0-9]/.test(ch);
}

/** The length of one UTF-8 sequence at b[i], or 0 when it is not a valid one. */
function runeLen(b: Uint8Array, i: number): number {
  const c = b[i] ?? 0;
  if (c < 0x80) return 1;
  const n = c >= 0xf0 && c <= 0xf4 ? 4 : c >= 0xe0 ? 3 : c >= 0xc2 && c <= 0xdf ? 2 : 0;
  if (n === 0 || (c >= 0xe0 && n !== 3 && c < 0xf0)) return 0;
  if (i + n > b.length) return 0;
  for (let k = 1; k < n; k++) if (((b[i + k] ?? 0) & 0xc0) !== 0x80) return 0;
  // Overlong, surrogate and past-U+10FFFF forms.
  const c1 = b[i + 1] ?? 0;
  if (c === 0xe0 && c1 < 0xa0) return 0;
  if (c === 0xed && c1 >= 0xa0) return 0;
  if (c === 0xf0 && c1 < 0x90) return 0;
  if (c === 0xf4 && c1 >= 0x90) return 0;
  return n;
}

/** errRegexp, ^([-+._a-zA-Z0-9]{1,32}|.): the text an "invalid value" names. */
function errToken(b: Uint8Array): string {
  let n = 0;
  while (n < 32 && n < b.length && isNotDelim(b[n])) n++;
  if (n > 0) return text(b.subarray(0, n));
  if (b.length === 0) return "";
  return text(b.subarray(0, Math.max(runeLen(b, 0), 1)));
}

/** Go's %q of a rune below a space. */
function quoteRune(r: number): string {
  const named: Record<number, string> = { 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r" };
  return `'${named[r] ?? `\\x${r.toString(16).padStart(2, "0")}`}'`;
}

/** Go's %q of a byte string (strconv.Quote, invalid UTF-8 as \x). */
function quoteBytes(b: Uint8Array): string {
  let out = '"';
  for (let i = 0; i < b.length; ) {
    const n = runeLen(b, i);
    if (n === 0) {
      out += `\\x${(b[i] ?? 0).toString(16).padStart(2, "0")}`;
      i++;
      continue;
    }
    const s = text(b.subarray(i, i + n));
    const c = s.codePointAt(0) ?? 0;
    if (s === '"' || s === "\\") out += `\\${s}`;
    else if (c < 0x20 || c === 0x7f) {
      const named: Record<number, string> = { 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r" };
      out += named[c] ?? `\\x${c.toString(16).padStart(2, "0")}`;
    } else out += s;
    i += n;
  }
  return `${out}"`;
}

/** internal/encoding/json's Decoder. */
class Decoder {
  private in: Uint8Array;
  private lastToken: Token = { kind: 0, pos: 0, raw: new Uint8Array() };
  private lastErr: ProtoJsonError | undefined;
  private lastCall: "read" | "peek" = "read";
  private readonly openStack: number[] = [];

  constructor(private readonly orig: Uint8Array) {
    this.in = orig;
  }

  private currPos(): number {
    return this.orig.length - this.in.length;
  }

  position(pos: number): string {
    const b = this.orig.subarray(0, pos);
    let line = 1;
    let last = -1;
    b.forEach((c, i) => {
      if (c === 0x0a) {
        line++;
        last = i;
      }
    });
    const col = Array.from(text(b.subarray(last + 1))).length + 1;
    return `(line ${String(line)}:${String(col)})`;
  }

  syntaxError(pos: number, msg: string): ProtoJsonError {
    return new ProtoJsonError(`syntax error ${this.position(pos)}: ${msg}`);
  }

  error(pos: number, msg: string): ProtoJsonError {
    return new ProtoJsonError(`${this.position(pos)}: ${msg}`);
  }

  private consume(n: number): void {
    this.in = this.in.subarray(n);
    let k = 0;
    while (k < this.in.length && isSpace(this.in[k])) k++;
    this.in = this.in.subarray(k);
  }

  private token(kind: number, n: number, extra: Partial<Token> = {}): Token {
    const tok = { kind, pos: this.currPos(), raw: this.in.subarray(0, n), ...extra };
    this.consume(n);
    return tok;
  }

  private matchWithDelim(lit: string): number {
    const n = lit.length;
    if (this.in.length < n) return 0;
    for (let k = 0; k < n; k++) if (this.in[k] !== lit.charCodeAt(k)) return 0;
    if (this.in.length > n && isNotDelim(this.in[n])) return 0;
    return n;
  }

  private parseNumber(): number {
    const s = this.in;
    let i = 0;
    if (s[i] === 0x2d) {
      i++;
      if (i >= s.length) return 0;
    }
    if (s[i] === 0x30) i++;
    else if (isDigit(s[i]) && s[i] !== 0x30) while (isDigit(s[i])) i++;
    else return 0;
    if (s.length - i >= 2 && s[i] === 0x2e && isDigit(s[i + 1])) {
      i += 2;
      while (isDigit(s[i])) i++;
    }
    if (s.length - i >= 2 && (s[i] === 0x65 || s[i] === 0x45)) {
      i++;
      if (s[i] === 0x2b || s[i] === 0x2d) {
        i++;
        if (i >= s.length) return 0;
      }
      while (isDigit(s[i])) i++;
    }
    if (i < s.length && isNotDelim(s[i])) return 0;
    return i;
  }

  /** parseString: the string's value and its length with the quotes. */
  private parseString(): { value: string; n: number } {
    const b = this.in;
    let i = 1;
    let out = "";
    const fail = (msg: string) => this.syntaxError(this.currPos(), msg);
    while (i < b.length) {
      const c = b[i] ?? 0;
      if (c === 0x22) return { value: out, n: i + 1 };
      if (c < 0x20) throw fail(`invalid character ${quoteRune(c)} in string`);
      if (c === 0x5c) {
        if (b.length - i < 2) throw new ProtoJsonError("unexpected EOF");
        const e = b[i + 1] ?? 0;
        const simple: Record<number, string> = { 0x22: '"', 0x5c: "\\", 0x2f: "/", 0x62: "\b", 0x66: "\f", 0x6e: "\n", 0x72: "\r", 0x74: "\t" };
        if (simple[e] !== undefined) {
          out += simple[e];
          i += 2;
          continue;
        }
        if (e !== 0x75) throw fail(`invalid escape code ${quoteBytes(b.subarray(i, i + 2))} in string`);
        if (b.length - i < 6) throw new ProtoJsonError("unexpected EOF");
        const hex = (at: number) => {
          const h = text(b.subarray(at + 2, at + 6));
          return /^[0-9a-fA-F]{4}$/.test(h) ? parseInt(h, 16) : -1;
        };
        let r = hex(i);
        if (r < 0) throw fail(`invalid escape code ${quoteBytes(b.subarray(i, i + 6))} in string`);
        i += 6;
        if (r >= 0xd800 && r <= 0xdfff) {
          if (b.length - i < 6) throw new ProtoJsonError("unexpected EOF");
          const lo = hex(i);
          const pair = r < 0xdc00 && lo >= 0xdc00 && lo <= 0xdfff ? 0x10000 + ((r - 0xd800) << 10) + (lo - 0xdc00) : 0xfffd;
          if (b[i] !== 0x5c || b[i + 1] !== 0x75 || pair === 0xfffd || lo < 0) throw fail(`invalid escape code ${quoteBytes(b.subarray(i, i + 6))} in string`);
          r = pair;
          i += 6;
        }
        out += String.fromCodePoint(r);
        continue;
      }
      const n = runeLen(b, i);
      if (n === 0) throw fail("invalid UTF-8 in string");
      out += text(b.subarray(i, i + n));
      i += n;
    }
    throw new ProtoJsonError("unexpected EOF");
  }

  private parseNext(): Token {
    this.consume(0);
    const b = this.in;
    if (b.length === 0) return this.token(K.EOF, 0);
    const c = b[0] ?? 0;
    const lit = (word: string, kind: number, extra: Partial<Token> = {}) => {
      const n = this.matchWithDelim(word);
      return n ? this.token(kind, n, extra) : undefined;
    };
    let tok: Token | undefined;
    switch (String.fromCharCode(c)) {
      case "n":
        tok = lit("null", K.Null);
        break;
      case "t":
        tok = lit("true", K.Bool, { bool: true });
        break;
      case "f":
        tok = lit("false", K.Bool, { bool: false });
        break;
      case '"': {
        const s = this.parseString();
        return this.token(K.String, s.n, { str: s.value });
      }
      case "{":
        return this.token(K.ObjectOpen, 1);
      case "}":
        return this.token(K.ObjectClose, 1);
      case "[":
        return this.token(K.ArrayOpen, 1);
      case "]":
        return this.token(K.ArrayClose, 1);
      case ",":
        return this.token(K.Comma, 1);
      default:
        if (c === 0x2d || isDigit(c)) {
          const n = this.parseNumber();
          if (n) tok = this.token(K.Number, n);
        }
    }
    if (tok) return tok;
    throw this.syntaxError(this.currPos(), `invalid value ${errToken(b)}`);
  }

  private isValueNext(): boolean {
    const top = this.openStack.at(-1);
    if (top === undefined) return this.lastToken.kind === 0;
    if (top === K.ObjectOpen) return (this.lastToken.kind & K.Name) !== 0;
    return (this.lastToken.kind & (K.ArrayOpen | K.Comma)) !== 0;
  }

  private unexpected(tok: Token): ProtoJsonError {
    return this.syntaxError(tok.pos, `unexpected token ${text(tok.raw)}`);
  }

  read(): Token {
    if (this.lastCall === "peek") {
      this.lastCall = "read";
      if (this.lastErr) throw this.lastErr;
      return this.lastToken;
    }
    this.lastCall = "read";
    const tok = this.parseNext();
    const last = this.lastToken.kind;
    switch (tok.kind) {
      case K.EOF:
        // Go's condition reads (kind&scalar)|ObjectClose|ArrayClose == 0, never true.
        if (this.openStack.length !== 0) throw new ProtoJsonError("unexpected EOF");
        break;
      case K.Null:
      case K.Bool:
      case K.Number:
        if (!this.isValueNext()) throw this.unexpected(tok);
        break;
      case K.String:
        if (this.isValueNext()) break;
        if ((last & (K.ObjectOpen | K.Comma)) === 0) throw this.unexpected(tok);
        if (this.in.length === 0) throw new ProtoJsonError("unexpected EOF");
        if (this.in[0] !== 0x3a) throw this.syntaxError(this.currPos(), `unexpected character ${text(this.in.subarray(0, 1))}, missing ":" after field name`);
        tok.kind = K.Name;
        this.consume(1);
        break;
      case K.ObjectOpen:
      case K.ArrayOpen:
        if (!this.isValueNext()) throw this.unexpected(tok);
        this.openStack.push(tok.kind);
        break;
      case K.ObjectClose:
        if (this.openStack.length === 0 || (last & (K.Name | K.Comma)) !== 0 || this.openStack.at(-1) !== K.ObjectOpen) throw this.unexpected(tok);
        this.openStack.pop();
        break;
      case K.ArrayClose:
        if (this.openStack.length === 0 || last === K.Comma || this.openStack.at(-1) !== K.ArrayOpen) throw this.unexpected(tok);
        this.openStack.pop();
        break;
      case K.Comma:
        if (this.openStack.length === 0 || (last & (SCALAR | K.ObjectClose | K.ArrayClose)) === 0) throw this.unexpected(tok);
        break;
    }
    this.lastToken = tok;
    if (tok.kind === K.Comma) return this.read();
    return tok;
  }

  peek(): Token {
    if (this.lastCall === "read") {
      try {
        this.lastToken = this.read();
        this.lastErr = undefined;
      } catch (err) {
        if (!(err instanceof ProtoJsonError)) throw err;
        this.lastToken = { kind: 0, pos: 0, raw: new Uint8Array() };
        this.lastErr = err;
      }
    }
    this.lastCall = "peek";
    if (this.lastErr) throw this.lastErr;
    return this.lastToken;
  }

  unexpectedToken(tok: Token): ProtoJsonError {
    return this.unexpected(tok);
  }

  rawOf(tok: Token): string {
    return text(tok.raw);
  }
}

/** protoreflect.Kind's String for a field. */
function kindName(f: { fieldKind: string; scalar?: ScalarType }): string {
  if (f.fieldKind === "enum") return "enum";
  if (f.fieldKind === "message") return "message";
  const names: Record<number, string> = {
    [ScalarType.DOUBLE]: "double",
    [ScalarType.FLOAT]: "float",
    [ScalarType.INT64]: "int64",
    [ScalarType.UINT64]: "uint64",
    [ScalarType.INT32]: "int32",
    [ScalarType.FIXED64]: "fixed64",
    [ScalarType.FIXED32]: "fixed32",
    [ScalarType.BOOL]: "bool",
    [ScalarType.STRING]: "string",
    [ScalarType.BYTES]: "bytes",
    [ScalarType.UINT32]: "uint32",
    [ScalarType.SFIXED32]: "sfixed32",
    [ScalarType.SFIXED64]: "sfixed64",
    [ScalarType.SINT32]: "sint32",
    [ScalarType.SINT64]: "sint64",
  };
  return names[f.scalar ?? 0] ?? "unknown";
}

/** A JSON number's exact integer value, when it has one (Token.Int's normalizeToIntString). */
function numberInt(raw: string): bigint | undefined {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d*))?$/.exec(raw);
  if (!m) return undefined;
  const [, sign, int = "", frac = "", expRaw] = m;
  const exp = expRaw === undefined || expRaw === "" || expRaw === "+" || expRaw === "-" ? 0 : Number(expRaw);
  if (!Number.isFinite(exp) || Math.abs(exp) > 1000) return undefined;
  let digits = int + frac;
  let point = int.length + exp;
  if (point < 0) return /^0*$/.test(digits) ? 0n : undefined;
  if (point >= digits.length) digits = digits + "0".repeat(point - digits.length);
  else if (!/^0*$/.test(digits.slice(point))) return undefined;
  point = Math.min(point, digits.length);
  const v = BigInt(digits.slice(0, point) || "0");
  return sign === "-" ? -v : v;
}

const INT_RANGE: Record<string, [bigint, bigint]> = {
  int32: [-(1n << 31n), (1n << 31n) - 1n],
  int64: [-(1n << 63n), (1n << 63n) - 1n],
  uint32: [0n, (1n << 32n) - 1n],
  uint64: [0n, (1n << 64n) - 1n],
};
const INT_KIND: Record<string, string> = { int32: "int32", sint32: "int32", sfixed32: "int32", int64: "int64", sint64: "int64", sfixed64: "int64", uint32: "uint32", fixed32: "uint32", uint64: "uint64", fixed64: "uint64" };

/** A number token or a number in a string (no spaces around it), as an integer of that width. */
function intOf(tok: Token, kind: string): boolean {
  const range = INT_RANGE[INT_KIND[kind] ?? ""];
  if (!range) return false;
  let raw: string;
  if (tok.kind === K.Number) raw = text(tok.raw);
  else if (tok.kind === K.String) {
    const s = tok.str ?? "";
    if (s.trim() !== s) return false;
    const inner = new Decoder(new TextEncoder().encode(s));
    try {
      const t = inner.read();
      if (t.kind !== K.Number) return false;
      raw = text(t.raw);
    } catch {
      return false;
    }
  } else return false;
  const v = numberInt(raw);
  return v !== undefined && v >= range[0] && v <= range[1];
}

function floatOf(tok: Token, bits: 32 | 64): boolean {
  let raw: string;
  if (tok.kind === K.Number) raw = text(tok.raw);
  else if (tok.kind === K.String) {
    const s = tok.str ?? "";
    if (s === "NaN" || s === "Infinity" || s === "-Infinity") return true;
    if (s.trim() !== s) return false;
    try {
      const t = new Decoder(new TextEncoder().encode(s)).read();
      if (t.kind !== K.Number) return false;
      raw = text(t.raw);
    } catch {
      return false;
    }
  } else return false;
  const v = Number(raw);
  if (!Number.isFinite(v)) return false;
  return bits === 64 || Math.abs(v) <= 3.4028234663852886e38;
}

function bytesOf(tok: Token): boolean {
  if (tok.kind !== K.String) return false;
  const s = (tok.str ?? "").replace(/[\r\n]/g, "");
  const url = /[-_]/.test(s);
  const alphabet = url ? "A-Za-z0-9\\-_" : "A-Za-z0-9+/";
  const padded = s.length % 4 === 0;
  // One flat character class (a repeated group overflows the regexp stack on a 10 MiB upload).
  const body = s.replace(/=+$/, "");
  const pad = s.length - body.length;
  if (!new RegExp(`^[${alphabet}]*$`).test(body)) return false;
  if (padded) return pad === 0 || (pad === 1 && body.length % 4 === 3) || (pad === 2 && body.length % 4 === 2);
  return pad === 0 && s.length % 4 !== 1;
}

const TIMESTAMP = "google.protobuf.Timestamp";
const DURATION = "google.protobuf.Duration";
const STRUCT = "google.protobuf.Struct";
const VALUE = "google.protobuf.Value";
const LIST_VALUE = "google.protobuf.ListValue";

/** time.Parse(time.RFC3339Nano) and protojson's checks after it (offsets up to 24:60, as Go allows). */
function validTimestamp(s: string): "ok" | "invalid" | "range" {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(s);
  if (!m) return "invalid";
  const [, y, mo, d, h, mi, se, frac, , sign, oh, om] = m;
  const n = (x: string | undefined) => Number(x ?? "0");
  if (n(mo) < 1 || n(mo) > 12 || n(h) > 23 || n(mi) > 59 || n(se) > 59 || n(oh) > 24 || n(om) > 60) return "invalid";
  const days = new Date(Date.UTC(n(y), n(mo), 0)).getUTCDate();
  if (n(d) < 1 || n(d) > days) return "invalid";
  if (frac !== undefined && frac.length > 10) return "invalid";
  const offset = (sign === "-" ? -1 : 1) * (n(oh) * 60 + n(om));
  const date = new Date(0);
  date.setUTCFullYear(n(y), n(mo) - 1, n(d));
  date.setUTCHours(n(h), n(mi) - offset, n(se), 0);
  const secs = date.getTime() / 1000;
  return secs < -62135596800 || secs > 253402300799 ? "range" : "ok";
}

function validDuration(s: string): "ok" | "invalid" | "range" {
  const m = /^-?(0|[1-9]\d*|(?=\.))(?:\.(\d{0,9}))?s$/.exec(s);
  if (!m || s === "s" || s === "-s") return "invalid";
  const secs = BigInt(m[1] || "0");
  if (secs > (1n << 63n) - 1n) return "invalid";
  return secs > 315576000000n ? "range" : "ok";
}

/** protojson's decoder over one message. */
class Walk {
  constructor(private readonly d: Decoder) {}

  message(desc: DescMessage): void {
    const d = this.d;
    switch (desc.typeName) {
      case TIMESTAMP:
      case DURATION: {
        const tok = d.read();
        if (tok.kind !== K.String) throw d.unexpectedToken(tok);
        const v = desc.typeName === TIMESTAMP ? validTimestamp(tok.str ?? "") : validDuration(tok.str ?? "");
        if (v === "invalid") throw d.error(tok.pos, `invalid ${desc.typeName} value ${d.rawOf(tok)}`);
        if (v === "range") throw d.error(tok.pos, `${desc.typeName} value out of range: ${d.rawOf(tok)}`);
        return;
      }
      case STRUCT: {
        const tok = d.peek();
        if (tok.kind !== K.ObjectOpen) throw d.unexpectedToken(tok);
        const fields = desc.fields.find((f) => f.number === 1);
        if (fields) this.map(fields);
        return;
      }
      case LIST_VALUE: {
        const tok = d.peek();
        if (tok.kind !== K.ArrayOpen) throw d.unexpectedToken(tok);
        const values = desc.fields.find((f) => f.number === 1);
        if (values) this.list(values);
        return;
      }
      case VALUE: {
        const tok = d.peek();
        const field = (n: number) => desc.fields.find((f) => f.number === n);
        switch (tok.kind) {
          case K.Null:
          case K.Bool:
          case K.String:
            d.read();
            return;
          case K.Number:
            d.read();
            if (!floatOf(tok, 64)) throw d.error(tok.pos, `invalid ${VALUE}: ${d.rawOf(tok)}`);
            return;
          case K.ObjectOpen: {
            const f = field(5);
            if (f?.message) this.message(f.message);
            return;
          }
          case K.ArrayOpen: {
            const f = field(6);
            if (f?.message) this.message(f.message);
            return;
          }
          default:
            throw d.error(tok.pos, `invalid ${VALUE}: ${d.rawOf(tok)}`);
        }
      }
    }
    const open = d.read();
    if (open.kind !== K.ObjectOpen) throw d.unexpectedToken(open);
    const seen = new Set<number>();
    const seenOneofs = new Set<string>();
    for (;;) {
      const tok = d.read();
      if (tok.kind === K.ObjectClose) return;
      if (tok.kind !== K.Name) throw d.unexpectedToken(tok);
      const name = tok.str ?? "";
      const fd = desc.fields.find((f) => f.jsonName === name) ?? desc.fields.find((f) => f.name === name);
      if (!fd) {
        this.skip();
        continue;
      }
      if (seen.has(fd.number)) throw d.error(tok.pos, `duplicate field ${d.rawOf(tok)}`);
      seen.add(fd.number);
      const next = d.peek();
      const nullable = fd.message?.typeName === VALUE || (fd.enum?.typeName === "google.protobuf.NullValue" && fd.fieldKind !== "list");
      if (next.kind === K.Null && !nullable) {
        d.read();
        continue;
      }
      if (fd.oneof) {
        if (seenOneofs.has(fd.oneof.name)) throw d.error(tok.pos, `error parsing ${d.rawOf(tok)}, oneof ${fd.oneof.parent.typeName}.${fd.oneof.name} is already set`);
        seenOneofs.add(fd.oneof.name);
      }
      if (fd.fieldKind === "list") this.list(fd);
      else if (fd.fieldKind === "map") this.map(fd);
      else if (fd.fieldKind === "message") this.message(fd.message);
      else this.scalar(fd, fd.fieldKind === "enum" ? { fieldKind: "enum" } : { fieldKind: "scalar", scalar: fd.scalar }, fd.jsonName);
    }
  }

  /** unmarshalScalar: one value of a scalar or enum kind, named jsonName in the error. */
  private scalar(fd: DescField | undefined, kind: { fieldKind: string; scalar?: ScalarType }, jsonName: string, enumName?: string): void {
    const d = this.d;
    const tok = d.read();
    const k = kindName(kind);
    let ok: boolean;
    if (kind.fieldKind === "enum") {
      const nullValue = (enumName ?? fd?.enum?.typeName) === "google.protobuf.NullValue";
      ok = tok.kind === K.String || (tok.kind === K.Number && intOf(tok, "int32")) || (tok.kind === K.Null && nullValue);
    } else if (k === "bool") ok = tok.kind === K.Bool;
    else if (k === "string") ok = tok.kind === K.String;
    else if (k === "bytes") ok = bytesOf(tok);
    else if (k === "float" || k === "double") ok = floatOf(tok, k === "float" ? 32 : 64);
    else ok = intOf(tok, k);
    if (!ok) throw d.error(tok.pos, `invalid value for ${k} field ${jsonName}: ${d.rawOf(tok)}`);
  }

  private list(fd: DescField): void {
    const d = this.d;
    const tok = d.read();
    if (tok.kind !== K.ArrayOpen) throw d.unexpectedToken(tok);
    for (;;) {
      if (d.peek().kind === K.ArrayClose) {
        d.read();
        return;
      }
      if (fd.fieldKind !== "list") return;
      if (fd.listKind === "message") this.message(fd.message);
      else if (fd.listKind === "enum") this.scalar(fd, { fieldKind: "enum" }, fd.jsonName, fd.enum.typeName);
      else this.scalar(fd, { fieldKind: "scalar", scalar: fd.scalar }, fd.jsonName);
    }
  }

  private map(fd: DescField): void {
    const d = this.d;
    const tok = d.read();
    if (tok.kind !== K.ObjectOpen) throw d.unexpectedToken(tok);
    if (fd.fieldKind !== "map") return;
    const keys = new Set<string>();
    for (;;) {
      const name = d.read();
      if (name.kind === K.ObjectClose) return;
      if (name.kind !== K.Name) throw d.unexpectedToken(name);
      const key = this.mapKey(name, fd.mapKey);
      if (keys.has(key)) throw d.error(name.pos, `duplicate map key ${d.rawOf(name)}`);
      keys.add(key);
      if (fd.mapKind === "message") this.message(fd.message);
      else if (fd.mapKind === "enum") this.scalar(undefined, { fieldKind: "enum" }, "value", fd.enum.typeName);
      else this.scalar(undefined, { fieldKind: "scalar", scalar: fd.scalar }, "value");
    }
  }

  /** unmarshalMapKey: the key, normalised (so "01" and "1" are one int key). */
  private mapKey(tok: Token, key: ScalarType): string {
    const name = tok.str ?? "";
    const k = kindName({ fieldKind: "scalar", scalar: key });
    if (k === "string") return name;
    if (k === "bool" && (name === "true" || name === "false")) return name;
    // strconv.ParseInt takes a sign, ParseUint none.
    const width = INT_KIND[k] ?? "";
    const range = INT_RANGE[width];
    if (range && (width.startsWith("u") ? /^\d+$/ : /^[+-]?\d+$/).test(name)) {
      const v = BigInt(name);
      if (v >= range[0] && v <= range[1]) return v.toString();
    }
    throw this.d.error(tok.pos, `invalid value for ${k} key: ${this.d.rawOf(tok)}`);
  }

  /** skipJSONValue: an unknown field's value. */
  private skip(): void {
    let open = 0;
    for (;;) {
      const tok = this.d.read();
      if (tok.kind === K.ObjectClose || tok.kind === K.ArrayClose) open--;
      else if (tok.kind === K.ObjectOpen || tok.kind === K.ArrayOpen) open++;
      else if (tok.kind === K.EOF) throw new ProtoJsonError("unexpected EOF");
      if (open <= 0) return;
    }
  }
}

/** protojson.Unmarshal's error for data as desc, after "proto: "; undefined when it decodes. */
export function protoJsonError(desc: DescMessage, data: Uint8Array): string | undefined {
  const d = new Decoder(data);
  try {
    new Walk(d).message(desc);
    const end = d.read();
    if (end.kind !== K.EOF) throw d.unexpectedToken(end);
    return undefined;
  } catch (err) {
    if (err instanceof ProtoJsonError) return err.message;
    throw err;
  }
}
