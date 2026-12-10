/** encoding/json's Marshal of a value as the daemon encodes a command's JSON result: HTML characters escaped. */
export function goJSON(v: unknown): string {
  return JSON.stringify(v)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll(" ", "\\u2028")
    .replaceAll(" ", "\\u2029");
}

/**
 * What encoding/json's Decoder.Decode finds reading the first JSON value of data (stream.go
 * readValue over scanner.go's state machine): the value's end, a *SyntaxError's words and
 * its Offset (the bytes read, the bad one included), io.EOF (nothing but white space) or
 * io.ErrUnexpectedEOF (the value is cut short).
 */
export type GoReadValue = { ok: true; end: number } | { ok: false; syntax: string; offset: number } | { ok: false; eof: "eof" | "unexpected" };

const enum Parse {
  ObjectKey,
  ObjectValue,
  ArrayValue,
}

/** scanner.go's quoteChar: the byte as strconv.Quote writes string(rune(c)), in single quotes. */
export function goQuoteChar(c: number): string {
  if (c === 0x27) return "'\\''";
  if (c === 0x22) return "'\"'";
  const named: Record<number, string> = { 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r", 0x5c: "\\\\" };
  const hex = (n: number, w: number) => n.toString(16).padStart(w, "0");
  let s: string;
  if (named[c] !== undefined) s = named[c];
  else if (c < 0x20 || c === 0x7f) s = `\\x${hex(c, 2)}`;
  // U+0080 to U+00A0 and the soft hyphen are not printable (strconv.IsPrint).
  else if ((c >= 0x80 && c <= 0xa0) || c === 0xad) s = `\\u${hex(c, 4)}`;
  else s = String.fromCharCode(c);
  return `'${s}'`;
}

const isSpace = (c: number) => c === 0x20 || c === 0x09 || c === 0x0d || c === 0x0a;
const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
const isHex = (c: number) => isDigit(c) || (c >= 0x61 && c <= 0x66) || (c >= 0x41 && c <= 0x46);

/** Decoder.readValue of the first value in data. */
export function goReadValue(data: Uint8Array): GoReadValue {
  type Step = (c: number) => "continue" | "end" | "endContainer" | "error";
  const stack: Parse[] = [];
  let err = "";
  let step: Step;
  const fail = (c: number, context: string): "error" => {
    err = `invalid character ${goQuoteChar(c)} ${context}`;
    step = () => "error";
    return "error";
  };
  const push = (c: number, p: Parse): "continue" | "error" => {
    stack.push(p);
    return stack.length <= 10000 ? "continue" : fail(c, "exceeded max depth");
  };
  const pop = () => {
    stack.pop();
    step = stack.length === 0 ? endTop : endValue;
  };
  // stateEndTop: a non-space byte is complained about on the next call; the value ends here.
  const endTop: Step = (c) => {
    if (!isSpace(c)) fail(c, "after top-level value");
    return "end";
  };
  const endValue: Step = (c) => {
    const n = stack.length;
    if (n === 0) {
      step = endTop;
      return endTop(c);
    }
    if (isSpace(c)) {
      step = endValue;
      return "continue";
    }
    switch (stack[n - 1]) {
      case Parse.ObjectKey:
        if (c === 0x3a) {
          stack[n - 1] = Parse.ObjectValue;
          step = beginValue;
          return "continue";
        }
        return fail(c, "after object key");
      case Parse.ObjectValue:
        if (c === 0x2c) {
          stack[n - 1] = Parse.ObjectKey;
          step = beginString;
          return "continue";
        }
        if (c === 0x7d) {
          pop();
          return "endContainer";
        }
        return fail(c, "after object key:value pair");
      default:
        if (c === 0x2c) {
          step = beginValue;
          return "continue";
        }
        if (c === 0x5d) {
          pop();
          return "endContainer";
        }
        return fail(c, "after array element");
    }
  };
  const lit = (want: number, next: Step, context: string): Step => (c) => {
    if (c === want) {
      step = next;
      return "continue";
    }
    return fail(c, context);
  };
  const tru = lit(0x65, endValue, "in literal true (expecting 'e')");
  const tr = lit(0x75, tru, "in literal true (expecting 'u')");
  const t = lit(0x72, tr, "in literal true (expecting 'r')");
  const fals = lit(0x65, endValue, "in literal false (expecting 'e')");
  const fal = lit(0x73, fals, "in literal false (expecting 's')");
  const fa = lit(0x6c, fal, "in literal false (expecting 'l')");
  const f = lit(0x61, fa, "in literal false (expecting 'a')");
  const nul = lit(0x6c, endValue, "in literal null (expecting 'l')");
  const nu = lit(0x6c, nul, "in literal null (expecting 'l')");
  const n = lit(0x75, nu, "in literal null (expecting 'u')");
  const e0: Step = (c) => (isDigit(c) ? "continue" : endValue(c));
  const eSign: Step = (c) => {
    if (isDigit(c)) {
      step = e0;
      return "continue";
    }
    return fail(c, "in exponent of numeric literal");
  };
  const e: Step = (c) => {
    if (c === 0x2b || c === 0x2d) {
      step = eSign;
      return "continue";
    }
    return eSign(c);
  };
  const dot0: Step = (c) => {
    if (isDigit(c)) return "continue";
    if (c === 0x65 || c === 0x45) {
      step = e;
      return "continue";
    }
    return endValue(c);
  };
  const dot: Step = (c) => {
    if (isDigit(c)) {
      step = dot0;
      return "continue";
    }
    return fail(c, "after decimal point in numeric literal");
  };
  const zero: Step = (c) => {
    if (c === 0x2e) {
      step = dot;
      return "continue";
    }
    if (c === 0x65 || c === 0x45) {
      step = e;
      return "continue";
    }
    return endValue(c);
  };
  const one: Step = (c) => {
    if (isDigit(c)) return "continue";
    return zero(c);
  };
  const neg: Step = (c) => {
    if (c === 0x30) {
      step = zero;
      return "continue";
    }
    if (c >= 0x31 && c <= 0x39) {
      step = one;
      return "continue";
    }
    return fail(c, "in numeric literal");
  };
  const hexStep = (next: () => Step): Step => (c) => {
    if (isHex(c)) {
      step = next();
      return "continue";
    }
    return fail(c, "in \\u hexadecimal character escape");
  };
  const u123: Step = hexStep(() => inString);
  const u12: Step = hexStep(() => u123);
  const u1: Step = hexStep(() => u12);
  const u: Step = hexStep(() => u1);
  const esc: Step = (c) => {
    if ([0x62, 0x66, 0x6e, 0x72, 0x74, 0x5c, 0x2f, 0x22].includes(c)) {
      step = inString;
      return "continue";
    }
    if (c === 0x75) {
      step = u;
      return "continue";
    }
    return fail(c, "in string escape code");
  };
  const inString: Step = (c) => {
    if (c === 0x22) {
      step = endValue;
      return "continue";
    }
    if (c === 0x5c) {
      step = esc;
      return "continue";
    }
    if (c < 0x20) return fail(c, "in string literal");
    return "continue";
  };
  const beginValue: Step = (c) => {
    if (isSpace(c)) return "continue";
    switch (c) {
      case 0x7b:
        step = beginStringOrEmpty;
        return push(c, Parse.ObjectKey);
      case 0x5b:
        step = beginValueOrEmpty;
        return push(c, Parse.ArrayValue);
      case 0x22:
        step = inString;
        return "continue";
      case 0x2d:
        step = neg;
        return "continue";
      case 0x30:
        step = zero;
        return "continue";
      case 0x74:
        step = t;
        return "continue";
      case 0x66:
        step = f;
        return "continue";
      case 0x6e:
        step = n;
        return "continue";
    }
    if (c >= 0x31 && c <= 0x39) {
      step = one;
      return "continue";
    }
    return fail(c, "looking for beginning of value");
  };
  const beginValueOrEmpty: Step = (c) => {
    if (isSpace(c)) return "continue";
    if (c === 0x5d) return endValue(c);
    return beginValue(c);
  };
  const beginString: Step = (c) => {
    if (isSpace(c)) return "continue";
    if (c === 0x22) {
      step = inString;
      return "continue";
    }
    return fail(c, "looking for beginning of object key string");
  };
  const beginStringOrEmpty: Step = (c) => {
    if (isSpace(c)) return "continue";
    if (c === 0x7d) {
      stack[stack.length - 1] = Parse.ObjectValue;
      return endValue(c);
    }
    return beginString(c);
  };
  step = beginValue;
  let bytes = 0;
  for (let i = 0; i < data.length; i++) {
    bytes++;
    const r = step(data[i] ?? 0);
    if (r === "end") return { ok: true, end: i };
    if (r === "endContainer" && stack.length === 0) return { ok: true, end: i + 1 };
    if (r === "error") return { ok: false, syntax: err, offset: bytes };
  }
  // At EOF: a value a space would end is whole; one begun is cut short.
  if (step(0x20) === "end") return { ok: true, end: data.length };
  return { ok: false, eof: data.some((c) => !isSpace(c)) ? "unexpected" : "eof" };
}
