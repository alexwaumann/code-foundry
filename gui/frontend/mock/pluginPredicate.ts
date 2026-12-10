/**
 * internal/store/plugin's CompilePredicate (predicate.go) as far as its error goes: a
 * manifest's when clause that does not compile is one of the plugin's Issues
 * (Manager.predicateIssues), "commands[0].when: unexpected "&" at 7 (the command is never
 * available)". The host fact names come from the daemon (mock/gen/plugin-facts.json).
 *
 * Regular expressions are checked for the commonest of regexp/syntax's errors (brackets,
 * parentheses, a trailing backslash, a repetition with nothing to repeat or repeated
 * twice); any other pattern is taken as compiling.
 */
import { HOST_FACTS } from "./gen";
import { goQuote } from "./invoke";
import type { Manifest } from "./pluginManifests";

const MAX_PREDICATE = 1024;
const MAX_NESTING = 32;
const HOST_NAMESPACES = ["view", "thread", "project", "workspace", "pr"];
const FACT_SEGMENT = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const COMPARE = ["==", "!=", "=~", "in"];

type Kind = "eof" | "ident" | "string" | "number" | "regex" | "op";
interface Tok {
  kind: Kind;
  text: string;
  pos: number;
}

class CompileError extends Error {}
const fail = (msg: string): never => {
  throw new CompileError(msg);
};

/** token.String. */
function show(t: Tok): string {
  if (t.kind === "eof") return "end of input";
  if (t.kind === "string") return goQuote(t.text);
  if (t.kind === "regex") return `/${t.text}/`;
  return `"${t.text}"`;
}

/** unicode.IsSpace. */
function isSpace(r: string): boolean {
  return /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]$/.test(r);
}
const isIdentStart = (r: string) => r === "_" || /^[A-Za-z]$/.test(r);
const isIdentRune = (r: string) => isIdentStart(r) || r === "-" || r === "." || (r >= "0" && r <= "9");

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  // Runes, as Go indexes them: positions count code points.
  const rs = Array.from(src);
  for (let i = 0; i < rs.length; ) {
    const r = rs[i] ?? "";
    if (isSpace(r)) {
      i++;
    } else if (isIdentStart(r)) {
      let j = i;
      while (j < rs.length && isIdentRune(rs[j] ?? "")) j++;
      const word = rs.slice(i, j).join("");
      out.push({ kind: word === "in" ? "op" : "ident", text: word, pos: i });
      i = j;
    } else if (r === '"' || r === "'") {
      let b = "";
      let j = i + 1;
      for (; j < rs.length && rs[j] !== r; j++) {
        if (rs[j] === "\\" && j + 1 < rs.length) j++;
        b += rs[j] ?? "";
      }
      if (j >= rs.length) fail(`unterminated string at ${String(i)}`);
      out.push({ kind: "string", text: b, pos: i });
      i = j + 1;
    } else if (r === "-" || (r >= "0" && r <= "9")) {
      let j = i + 1;
      while (j < rs.length && (rs[j] === "." || ((rs[j] ?? "") >= "0" && (rs[j] ?? "") <= "9"))) j++;
      const text = rs.slice(i, j).join("");
      // strconv.ParseFloat of [-]digits and dots: one dot at most, a digit somewhere, finite.
      if (!/^-?(\d+\.?\d*|\.\d+)$/.test(text) || !Number.isFinite(Number(text))) fail(`bad number ${goQuote(text)} at ${String(i)}`);
      out.push({ kind: "number", text, pos: i });
      i = j;
    } else if (r === "/" && out.length > 0 && out[out.length - 1]?.kind === "op" && out[out.length - 1]?.text === "=~") {
      let b = "";
      let j = i + 1;
      for (; j < rs.length && rs[j] !== "/"; j++) {
        if (rs[j] === "\\" && j + 1 < rs.length && rs[j + 1] === "/") j++;
        b += rs[j] ?? "";
      }
      if (j >= rs.length) fail(`unterminated regular expression at ${String(i)}`);
      out.push({ kind: "regex", text: b, pos: i });
      i = j + 1;
    } else {
      const two = i + 1 < rs.length ? r + (rs[i + 1] ?? "") : "";
      if (["&&", "||", "==", "!=", "=~"].includes(two)) {
        out.push({ kind: "op", text: two, pos: i });
        i += 2;
      } else if ("()[],!".includes(r)) {
        out.push({ kind: "op", text: r, pos: i });
        i++;
      } else {
        fail(`unexpected ${goQuote(r)} at ${String(i)}`);
      }
    }
  }
  out.push({ kind: "eof", text: "", pos: rs.length });
  return out;
}

/** regexp.Compile's error for the commonest mistakes, "" otherwise. */
function regexpError(re: string): string {
  const err = (code: string, arg: string) => `error parsing regexp: ${code}: \`${arg}\``;
  const rs = Array.from(re);
  let depth = 0;
  // Whether the last thing parsed can be repeated, and whether it was a repetition.
  let operand = false;
  let repeated = "";
  for (let i = 0; i < rs.length; i++) {
    const c = rs[i] ?? "";
    if (c === "\\") {
      if (i + 1 >= rs.length) return err("trailing backslash at end of expression", "");
      i++;
      const e = rs[i] ?? "";
      // parseEscape: punctuation, the named escapes, octal and hex; any other letter or digit is no escape.
      const octal = e === "0" || (e >= "1" && e <= "7" && (rs[i + 1] ?? "") >= "0" && (rs[i + 1] ?? "") <= "7");
      if (/^[0-9A-Za-z]$/.test(e) ? !octal && !"afnrtvxAbBzQpPdDsSwW".includes(e) : e.charCodeAt(0) >= 0x80) return err("invalid escape sequence", `\\${e}`);
      operand = true;
      repeated = "";
    } else if (c === "[") {
      let j = i + 1;
      if (rs[j] === "^") j++;
      if (rs[j] === "]") j++;
      for (; j < rs.length && rs[j] !== "]"; j++) if (rs[j] === "\\") j++;
      if (j >= rs.length) return err("missing closing ]", rs.slice(i).join(""));
      i = j;
      operand = true;
      repeated = "";
    } else if (c === "(") {
      depth++;
      operand = false;
      repeated = "";
      if (rs[i + 1] === "?") {
        // A flag group or a named capture: skipped to its end.
        while (i + 1 < rs.length && rs[i + 1] !== ")" && rs[i + 1] !== ":") i++;
      }
    } else if (c === ")") {
      if (depth === 0) return err("unexpected )", re);
      depth--;
      operand = true;
      repeated = "";
    } else if (c === "|") {
      operand = false;
      repeated = "";
    } else if (c === "*" || c === "+" || c === "?") {
      let op = c;
      if (rs[i + 1] === "?") op += rs[++i] ?? "";
      if (repeated) return err("invalid nested repetition operator", repeated + op);
      if (!operand) return err("missing argument to repetition operator", op);
      repeated = op;
    } else {
      operand = true;
      repeated = "";
    }
  }
  if (depth > 0) return err("missing closing )", re);
  return "";
}

function checkFactName(name: string): void {
  const segs = name.split(".");
  if (!segs.every((s) => FACT_SEGMENT.test(s))) fail(`${goQuote(name)} is not a fact name`);
  if (HOST_NAMESPACES.includes(segs[0] ?? "")) {
    if (!HOST_FACTS.includes(name)) fail(`unknown fact ${goQuote(name)} (host facts: ${HOST_FACTS.join(", ")})`);
    return;
  }
  if (segs.length < 2) fail(`unknown fact ${goQuote(name)}: a plugin's fact is <plugin>.<key>`);
}

class Parser {
  i = 0;
  constructor(readonly toks: Tok[]) {}
  peek(): Tok {
    return this.toks[this.i] ?? { kind: "eof", text: "", pos: 0 };
  }
  next(): Tok {
    const t = this.peek();
    if (t.kind !== "eof") this.i++;
    return t;
  }
  isOp(s: string): boolean {
    const t = this.peek();
    return t.kind === "op" && t.text === s;
  }

  expr(depth: number): void {
    if (depth > MAX_NESTING) fail("nested too deeply");
    for (;;) {
      for (;;) {
        this.unary(depth);
        if (!this.isOp("&&")) break;
        this.next();
      }
      if (!this.isOp("||")) break;
      this.next();
    }
  }

  unary(depth: number): void {
    if (depth > MAX_NESTING) fail("nested too deeply");
    if (this.isOp("!")) {
      this.next();
      this.unary(depth + 1);
      return;
    }
    if (this.isOp("(")) {
      this.next();
      this.expr(depth + 1);
      if (!this.isOp(")")) {
        const t = this.peek();
        fail(`expected ")" at ${String(t.pos)}, found ${show(t)}`);
      }
      this.next();
      return;
    }
    const l = this.operand(false);
    const t = this.peek();
    if (t.kind !== "op" || !COMPARE.includes(t.text)) {
      if (l) fail("a regular expression only goes right of =~");
      return;
    }
    this.next();
    if (l) fail("a regular expression only goes right of =~");
    const r = this.operand(t.text === "=~");
    if (t.text === "=~" && !r) fail(`=~ at ${String(t.pos)} needs a /regular expression/ on its right`);
    if (t.text !== "=~" && r) fail("a regular expression only goes right of =~");
    const n = this.peek();
    if (n.kind === "op" && COMPARE.includes(n.text)) fail(`comparisons do not chain (at ${String(n.pos)}): use && or parentheses`);
  }

  /** operand: whether it is a regular expression. */
  operand(regexOK: boolean): boolean {
    const t = this.next();
    switch (t.kind) {
      case "ident":
        if (t.text === "true" || t.text === "false" || t.text === "null") return false;
        checkFactName(t.text);
        return false;
      case "string":
      case "number":
        return false;
      case "regex": {
        if (!regexOK) fail("a regular expression only goes right of =~");
        const e = regexpError(t.text);
        if (e) fail(`regular expression at ${String(t.pos)}: ${e}`);
        return true;
      }
      case "op":
        if (t.text === "[") {
          this.list();
          return false;
        }
    }
    return fail(`expected a fact or a value at ${String(t.pos)}, found ${show(t)}`);
  }

  list(): void {
    let n = 0;
    while (!this.isOp("]")) {
      if (n > 0) {
        if (!this.isOp(",")) {
          const t = this.peek();
          fail(`expected "," or "]" at ${String(t.pos)}, found ${show(t)}`);
        }
        this.next();
      }
      const t = this.next();
      if (!(t.kind === "string" || t.kind === "number" || (t.kind === "ident" && (t.text === "true" || t.text === "false")))) fail(`a list holds literals; found ${show(t)} at ${String(t.pos)}`);
      n++;
    }
    this.next();
  }
}

/** CompilePredicate's error for a when clause, "" when it compiles (or is empty). */
export function predicateError(src: string): string {
  if (src === "") return "";
  try {
    if (Buffer.byteLength(src) > MAX_PREDICATE) fail(`longer than ${String(MAX_PREDICATE)} bytes`);
    const p = new Parser(lex(src));
    p.expr(0);
    const t = p.peek();
    if (t.kind !== "eof") fail(`unexpected ${show(t)} at ${String(t.pos)}`);
    return "";
  } catch (e) {
    if (e instanceof CompileError) return e.message;
    throw e;
  }
}

/** Manager.predicateIssues: the manifest's when clauses that do not compile. */
export function predicateIssues(m: Manifest): string[] {
  const out: string[] = [];
  m.commands.forEach((c, i) => {
    const e = predicateError(c.when ?? "");
    if (e) out.push(`commands[${String(i)}].when: ${e} (the command is never available)`);
  });
  m.surfaces.forEach((s, i) => {
    const e = predicateError(s.when ?? "");
    if (e) out.push(`surfaces[${String(i)}].when: ${e} (the surface is never available)`);
  });
  return out;
}
