/**
 * A ripgrep pattern (Rust's regex-syntax) checked as ripgrep checks it and translated to a
 * JavaScript RegExp (flag v) for the mock's text search (mock/textSearch.ts). ripgrep compiles
 * the pattern inside a group, `(?:pattern)`, so a pattern is parsed the same way here and a
 * refusal has regex-syntax's words ("unclosed group", "repetition operator missing
 * expression", …) at the same point: the parse follows regex-syntax's ast parser (groups,
 * flags, counted and uncounted repetition, escapes, character classes with their nested sets
 * and operators, ASCII classes) and its translation's checks (Unicode properties).
 *
 * What it accepts it translates: flags (i, m, s, U, x; u and R change nothing here) apply to
 * each atom as a modifier group, captures become plain groups (nothing reads them), \d \s \w
 * and \b are Unicode-aware as Rust's are, and a repetition of a repetition (a**) is grouped.
 * The nest limit (250) is regex-syntax's NestLimiter. The compiled-size limit (100 MiB) is an
 * estimate: each atom's compiled size as measured against ripgrep, times its repetitions,
 * so a pattern near the limit may be judged otherwise. Not modelled: the capture limit.
 */

/** A pattern ripgrep refuses: regex-syntax's description of why. */
export class RustRegexError extends Error {}

const fail = (msg: string): never => {
  throw new RustRegexError(msg);
};

const E = {
  classEscapeInvalid: "invalid escape sequence found in character class",
  classRangeInvalid: "invalid character class range, the start must be <= the end",
  classRangeLiteral: "invalid range boundary, must be a literal",
  classUnclosed: "unclosed character class",
  decimalEmpty: "decimal literal empty",
  decimalInvalid: "decimal literal invalid",
  hexEmpty: "hexadecimal literal empty",
  hexInvalid: "hexadecimal literal is not a Unicode scalar value",
  hexInvalidDigit: "invalid hexadecimal digit",
  escapeEof: "incomplete escape sequence, reached end of pattern prematurely",
  escapeUnrecognized: "unrecognized escape sequence",
  flagDangling: "dangling flag negation operator",
  flagDuplicate: "duplicate flag",
  flagRepeatedNegation: "flag negation operator repeated",
  flagEof: "expected flag but got end of regex",
  flagUnrecognized: "unrecognized flag",
  nameDuplicate: "duplicate capture group name",
  nameEmpty: "empty capture group name",
  nameInvalid: "invalid capture group character",
  nameEof: "unclosed capture group name",
  groupUnclosed: "unclosed group",
  groupUnopened: "unopened group",
  repCountInvalid: "invalid repetition count range, the start must be <= the end",
  repCountDecimalEmpty: "repetition quantifier expects a valid decimal",
  repCountUnclosed: "unclosed counted repetition",
  repMissing: "repetition operator missing expression",
  specialUnclosed: "special word boundary assertion is either unclosed or contains an invalid character",
  specialUnrecognized: "unrecognized special word boundary assertion, valid choices are: start, end, start-half or end-half",
  specialOrRepEof: "found either the beginning of a special word boundary or a bounded repetition on a \\b with an opening brace, but no closing brace",
  backreference: "backreferences are not supported",
  lookAround: "look-around, including look-ahead and look-behind, is not supported",
  propertyNotFound: "Unicode property not found",
  propertyValueNotFound: "Unicode property value not found",
};

interface Flags {
  i: boolean;
  m: boolean;
  s: boolean;
  U: boolean;
  x: boolean;
}

/** A parsed piece: its JavaScript source, and whether a repetition may follow it. */
interface Piece {
  js: string;
  /** Empty (nothing parsed, or a flag group): a repetition of it is missing its expression. */
  empty?: boolean;
  /** Its AST's depth as the NestLimiter counts it (groups, repetitions, concatenations, alternations, bracketed classes); 0 for a base case. */
  depth?: number;
  /** Its estimated compiled size in bytes (SIZE). */
  size?: number;
  /** A greedy uncounted repetition: its operator and its operand's source (a repetition of it collapses). */
  rep?: { op: string; inner: string };
}

/** A class item: a literal (a range end) or a set. */
interface ClassItem {
  js: string;
  literal?: number;
  depth?: number;
  size?: number;
}

/** regex-syntax's default nest limit, as ripgrep keeps it. */
const NEST_LIMIT = 250;
/** ripgrep's --regex-size-limit default. */
const SIZE_LIMIT = 100 * 1024 * 1024;
/** An atom's compiled size in bytes, measured against ripgrep (how many of one fit under SIZE_LIMIT). */
const SIZE = { literal: 31, folded: 70, dot: 999, word: 49908, digit: 5123, space: 716, letter: 42833, number: 9748, property: 2350, ascii: 71, foldedAscii: 303, negatedAscii: 1070 };
const PERL_SIZE: Record<string, number> = { d: SIZE.digit, D: SIZE.digit, s: SIZE.space, S: SIZE.space, w: SIZE.word, W: SIZE.word };

/** A literal's size: its UTF-8 bytes, a cased letter under i folded. */
function literalSize(cp: number, f: Flags): number {
  const c = String.fromCodePoint(cp);
  return (f.i && /\p{Cased}/u.test(c) ? SIZE.folded : SIZE.literal) * Buffer.byteLength(c);
}

/** A Unicode class's size by its property (as the JS name it became). */
function propertySize(js: string): number {
  if (/\{(L|Letter|Alphabetic)\}/.test(js)) return SIZE.letter;
  if (/\{(N|Number)\}/.test(js)) return SIZE.number;
  return SIZE.property;
}

// Unicode-aware \w, as Rust's: alphabetic, marks, decimal digits, connector punctuation, joiners.
export const RUST_WORD = "[\\p{Alphabetic}\\p{M}\\p{Nd}\\p{Pc}\\p{Join_Control}]";
const PERL: Record<string, string> = {
  d: "\\p{Nd}",
  D: "\\P{Nd}",
  s: "\\p{White_Space}",
  S: "\\P{White_Space}",
  w: RUST_WORD,
  W: `[^${RUST_WORD.slice(1, -1)}]`,
};
const ASCII_CLASSES: Record<string, string> = {
  alnum: "0-9A-Za-z",
  alpha: "A-Za-z",
  ascii: "\\u{0}-\\u{7f}",
  blank: "\\t ",
  cntrl: "\\u{0}-\\u{1f}\\u{7f}",
  digit: "0-9",
  graph: "!-~",
  lower: "a-z",
  print: " -~",
  punct: "!-\\/:-@\\[-`\\{-~",
  space: "\\t\\n\\v\\f\\r ",
  upper: "A-Z",
  word: "0-9A-Za-z_",
  xdigit: "0-9A-Fa-f",
};

const isMeta = (c: string) => "\\.+*?()|[]{}^$#&-~".includes(c);
function isEscapeable(c: string): boolean {
  if (isMeta(c)) return true;
  const n = c.codePointAt(0) ?? 0;
  if (n > 0x7f) return false;
  return !/[0-9A-Za-z<>]/.test(c);
}
const isHex = (c: string) => /^[0-9A-Fa-f]$/.test(c);
const isSpace = (c: string) => /^\s$/u.test(c);

/** A code point as a literal in a v-mode pattern, in or out of a class. */
function lit(cp: number): string {
  const c = String.fromCodePoint(cp);
  return /[0-9A-Za-z]/.test(c) ? c : `\\u{${cp.toString(16)}}`;
}

/** Is \p{name} a property JavaScript knows; with loose names (case, spaces, _ and -) as Rust allows. */
function jsProperty(raw: string): string | undefined {
  const tryName = (n: string) => {
    try {
      new RegExp(`\\p{${n}}`, "v");
      return n;
    } catch {
      return undefined;
    }
  };
  const name = raw.trim();
  const eq = name.search(/!=|=|:/);
  if (eq >= 0) {
    const key = name.slice(0, eq).replace(/[\s_-]/g, "").toLowerCase();
    const value = name.slice(name.indexOf(name[eq + 1] === "=" ? "=" : name[eq] ?? "", eq) + 1).replace(/^=/, "");
    const prop = ({ gc: "General_Category", generalcategory: "General_Category", sc: "Script", script: "Script", scx: "Script_Extensions", scriptextensions: "Script_Extensions" } as Record<string, string>)[key];
    if (!prop) return fail(E.propertyNotFound);
    const v = loose(value);
    for (const cand of v) if (tryName(`${prop}=${cand}`)) return `${prop}=${cand}`;
    return fail(E.propertyValueNotFound);
  }
  for (const cand of loose(name)) {
    const ok = tryName(cand) ?? tryName(`Script=${cand}`);
    if (ok) return ok;
  }
  return fail(E.propertyNotFound);
}

/** The spellings to try for a loose Unicode name: as given, Title_Case words, joined words, upper case. */
function loose(name: string): string[] {
  const words = name
    .trim()
    .split(/[\s_-]+/)
    .filter(Boolean);
  const title = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  const lowerKey = words.join("").toLowerCase();
  const ALIASES: Record<string, string> = { any: "Any", ascii: "ASCII", assigned: "Assigned", whitespace: "White_Space", space: "White_Space", alphabetic: "Alphabetic", alpha: "Alphabetic" };
  const out = [name.trim(), title.join("_"), title.join(""), words.join("_").toUpperCase(), ALIASES[lowerKey] ?? ""].filter(Boolean);
  // Rust also takes a name with "is" in front (Is_Greek, isLu).
  const rest = name.trim().replace(/^is[\s_-]*/i, "");
  return rest !== name.trim() && rest !== "" ? [...out, ...loose(rest)] : out;
}

/** ripgrep's own refusal of a pattern with a literal line break, as the daemon passes it on. */
const NEWLINE = 'the literal "\\n" is not allowed in a regex\n\nConsider enabling multiline mode with the --multiline flag (or -U for short).\nWhen multiline mode is enabled, new line characters can be matched.';

class Parser {
  private readonly s: string[];
  private i = 0;
  private readonly names = new Set<string>();
  /** A literal line break: ripgrep refuses it after the parse (it searches line by line). */
  private newline = false;
  /** The translation's first error (an unknown Unicode property), reported after the nest limit. */
  private translateErr: string | undefined;

  constructor(pattern: string) {
    this.s = Array.from(pattern);
  }

  private eof(): boolean {
    return this.i >= this.s.length;
  }
  private char(): string {
    return this.s[this.i] ?? "";
  }
  private peek(): string | undefined {
    return this.s[this.i + 1];
  }
  private bump(): boolean {
    if (this.eof()) return false;
    this.i++;
    return !this.eof();
  }
  private bumpIf(prefix: string): boolean {
    const p = Array.from(prefix);
    if (p.every((c, k) => this.s[this.i + k] === c)) {
      this.i += p.length;
      return true;
    }
    return false;
  }
  /** bump_space: in x mode, white space and # comments are skipped. */
  private bumpSpace(f: Flags): void {
    if (!f.x) return;
    while (!this.eof()) {
      if (isSpace(this.char())) this.i++;
      else if (this.char() === "#") {
        while (!this.eof() && this.char() !== "\n") this.i++;
      } else break;
    }
  }
  private bumpAndSpace(f: Flags): boolean {
    if (!this.bump()) return false;
    this.bumpSpace(f);
    return !this.eof();
  }
  /** peek_space: the next character after white space (x mode). */
  private peekSpace(f: Flags): string | undefined {
    if (!f.x) return this.peek();
    let k = this.i + 1;
    while (k < this.s.length) {
      const c = this.s[k] ?? "";
      if (isSpace(c)) k++;
      else if (c === "#") {
        while (k < this.s.length && this.s[k] !== "\n") k++;
      } else return c;
    }
    return undefined;
  }

  /** The whole pattern, as one group's contents. */
  parse(base: Flags): string {
    const out = this.group(base, false);
    if (!this.eof()) fail(E.groupUnopened);
    // After the parse: the nest limit, the translation's errors, then ripgrep's line-break check, then compiling under the size limit.
    if ((out.depth ?? 0) > NEST_LIMIT) fail(`exceed the maximum number of nested parentheses/brackets (${String(NEST_LIMIT)})`);
    if (this.translateErr) fail(this.translateErr);
    if (this.newline) fail(NEWLINE);
    if ((out.size ?? 0) > SIZE_LIMIT) fail(`compiled regex exceeds size limit of ${String(SIZE_LIMIT)}`);
    return out.js;
  }

  /** A group's contents: alternatives of concatenations, to its ')' (inner) or the end. */
  private group(start: Flags, inner: boolean): Piece {
    const f = { ...start };
    const alts: Piece[] = [];
    let concat: Piece[] = [];
    // A concatenation of more than one item is a node of its own, one item is that item.
    const joined = (items: Piece[]): Piece => {
      const real = items.filter((p) => !p.empty);
      const depth = Math.max(0, ...real.map((p) => p.depth ?? 0)) + (real.length > 1 ? 1 : 0);
      return { js: items.map((p) => p.js).join(""), depth, size: real.reduce((n, p) => n + (p.size ?? 0), 0) };
    };
    for (;;) {
      this.bumpSpace(f);
      if (this.eof()) {
        if (inner) fail(E.groupUnclosed);
        break;
      }
      const c = this.char();
      if (c === ")") {
        if (!inner) fail(E.groupUnopened);
        this.i++;
        break;
      }
      if (c === "|") {
        alts.push(joined(concat));
        concat = [];
        this.i++;
        continue;
      }
      if (c === "(") {
        concat.push(this.groupOpen(f));
        continue;
      }
      if (c === "?" || c === "*" || c === "+") {
        const last = concat.pop();
        if (!last || last.empty) fail(E.repMissing);
        this.i++;
        let lazy = false;
        if (!this.eof() && this.char() === "?") {
          lazy = true;
          this.i++;
        }
        if (f.U) lazy = !lazy;
        const depth = (last?.depth ?? 0) + 1;
        // A greedy repetition of a greedy repetition matches what one does ((x*)* is x*, (x+)+ is x+, (x?)? is x?, else x*):
        // one operator, so JavaScript's backtracking does not go exponential where ripgrep's automaton does not.
        if (!lazy && last?.rep) {
          const op = c === last.rep.op && c !== "*" ? c : "*";
          concat.push({ js: `(?:${last.rep.inner})${op}`, depth, size: last.size ?? 0, rep: { op, inner: last.rep.inner } });
          continue;
        }
        concat.push({ js: `(?:${last?.js ?? ""})${c}${lazy ? "?" : ""}`, depth, size: last?.size ?? 0, ...(lazy ? {} : { rep: { op: c, inner: last?.js ?? "" } }) });
        continue;
      }
      if (c === "{") {
        concat.push(this.counted(f, concat.pop()));
        continue;
      }
      if (c === "[") {
        const cls = this.classOpen(f);
        concat.push({ ...cls, js: this.ci(f, cls.js) });
        continue;
      }
      concat.push(this.primitive(f));
    }
    alts.push(joined(concat));
    const depth = Math.max(0, ...alts.map((p) => p.depth ?? 0)) + (alts.length > 1 ? 1 : 0);
    // Alternatives that are each one character class (or literal) compile as one class: about the largest's size.
    const single = alts.every((p) => (p.depth ?? 0) === 0);
    const size = single ? Math.max(0, ...alts.map((p) => p.size ?? 0)) : alts.reduce((n, p) => n + (p.size ?? 0), 0);
    return { js: alts.map((p) => p.js).join("|"), depth, size };
  }

  /** An atom under the case flag: a modifier group when it differs from none. */
  private ci(f: Flags, js: string): string {
    return f.i ? `(?i:${js})` : js;
  }

  private groupOpen(f: Flags): Piece {
    // parse_group: '(' then a look-around, a named capture, flags, or a capture.
    if (!this.bumpAndSpace(f)) fail(E.groupUnclosed);
    if (["?=", "?!", "?<=", "?<!"].some((p) => Array.from(p).every((c, k) => this.s[this.i + k] === c))) fail(E.lookAround);
    if (this.bumpIf("?P<") || this.bumpIf("?<")) {
      this.captureName();
      const g = this.group(f, true);
      return { js: `(?:${g.js})`, depth: (g.depth ?? 0) + 1, size: g.size ?? 0 };
    }
    if (this.bumpIf("?")) {
      if (this.eof()) fail(E.groupUnclosed);
      const { items, count } = this.flags();
      const end = this.char();
      this.i++;
      const next = { ...f };
      for (const [flag, on] of items) next[flag] = on;
      if (end === ")") {
        if (count === 0) fail(E.repMissing);
        // (?flags): the rest of the enclosing group.
        Object.assign(f, next);
        return { js: "", empty: true };
      }
      const g = this.group(next, true);
      return { js: `(?:${g.js})`, depth: (g.depth ?? 0) + 1, size: g.size ?? 0 };
    }
    const g = this.group(f, true);
    return { js: `(?:${g.js})`, depth: (g.depth ?? 0) + 1, size: g.size ?? 0 };
  }

  private captureName(): void {
    if (this.eof()) fail(E.nameEof);
    const start = this.i;
    for (;;) {
      const c = this.char();
      if (c === ">") break;
      const first = this.i === start;
      const ok = first ? c === "_" || /\p{Alphabetic}/u.test(c) : c === "_" || c === "." || c === "[" || c === "]" || /[\p{Alphabetic}\p{N}]/u.test(c);
      if (!ok) fail(E.nameInvalid);
      if (!this.bump()) break;
    }
    const end = this.i;
    if (this.eof()) fail(E.nameEof);
    this.i++;
    const name = this.s.slice(start, end).join("");
    if (name === "") fail(E.nameEmpty);
    if (this.names.has(name)) fail(E.nameDuplicate);
    this.names.add(name);
  }

  /** parse_flags: to ':' or ')'. */
  private flags(): { items: [keyof Flags, boolean][]; count: number } {
    const items: [keyof Flags, boolean][] = [];
    let count = 0;
    const seen = new Set<string>();
    let negated = false;
    let lastWasNegation = false;
    while (this.char() !== ":" && this.char() !== ")") {
      const c = this.char();
      if (c === "-") {
        if (seen.has("-")) fail(E.flagRepeatedNegation);
        seen.add("-");
        negated = true;
        lastWasNegation = true;
      } else {
        lastWasNegation = false;
        if (!"imsUuxR".includes(c) || c === "") fail(E.flagUnrecognized);
        if (seen.has(c)) fail(E.flagDuplicate);
        seen.add(c);
        count++;
        if ("imsUx".includes(c)) items.push([c as keyof Flags, !negated]);
      }
      if (!this.bump()) fail(E.flagEof);
    }
    if (lastWasNegation) fail(E.flagDangling);
    return { items, count };
  }

  /** parse_counted_repetition. */
  private counted(f: Flags, last: Piece | undefined): Piece {
    if (!last || last.empty) fail(E.repMissing);
    if (!this.bumpAndSpace(f)) fail(E.repCountUnclosed);
    const decimal = () => {
      try {
        return this.decimal();
      } catch (err) {
        if (err instanceof RustRegexError && err.message === E.decimalEmpty) fail(E.repCountDecimalEmpty);
        throw err;
      }
    };
    const min = decimal();
    if (this.eof()) fail(E.repCountUnclosed);
    let max: number | null = min;
    if (this.char() === ",") {
      if (!this.bumpAndSpace(f)) fail(E.repCountUnclosed);
      max = this.char() !== "}" ? decimal() : null;
    }
    if (this.eof() || this.char() !== "}") fail(E.repCountUnclosed);
    let lazy = false;
    if (this.bumpAndSpace(f) && this.char() === "?") {
      lazy = true;
      this.i++;
    }
    if (max !== null && min > max) fail(E.repCountInvalid);
    if (f.U) lazy = !lazy;
    const q = max === null ? `{${String(min)},}` : max === min ? `{${String(min)}}` : `{${String(min)},${String(max)}}`;
    // The compiler makes a copy of the expression for each counted repetition (at least one).
    const copies = Math.max(1, max ?? min);
    return { js: `(?:${last?.js ?? ""})${q}${lazy ? "?" : ""}`, depth: (last?.depth ?? 0) + 1, size: (last?.size ?? 0) * copies };
  }

  /** parse_decimal: digits with any white space around them (x mode or not), as a u32. */
  private decimal(): number {
    const space = () => {
      while (!this.eof() && isSpace(this.char())) this.i++;
    };
    space();
    let d = "";
    while (!this.eof() && /[0-9]/.test(this.char())) {
      d += this.char();
      this.bump();
    }
    space();
    if (d === "") fail(E.decimalEmpty);
    const n = Number(d);
    if (n > 0xffffffff) fail(E.decimalInvalid);
    return n;
  }

  /** parse_primitive: a literal, an escape, '.', '^' or '$'. */
  private primitive(f: Flags): Piece {
    const c = this.char();
    if (c === "\\") return this.escape(f, false);
    this.i++;
    if (c === ".") return { js: f.s ? "[^]" : "[^\\n]", size: SIZE.dot };
    if (c === "^") return { js: f.m ? "(?:(?<=\\n)|^)" : "^" };
    if (c === "$") return { js: f.m ? "(?:(?=\\n)|$)" : "$" };
    return { js: this.ci(f, lit(c.codePointAt(0) ?? 0)), size: literalSize(c.codePointAt(0) ?? 0, f) };
  }

  /**
   * parse_escape: in a class (inClass) it yields a class item, an assertion there being
   * an error; outside, a piece.
   */
  private escape(f: Flags, inClass: boolean): Piece | ClassItem {
    if (!this.bump()) fail(E.escapeEof);
    const c = this.char();
    if (/[0-9]/.test(c)) fail(E.backreference);
    if (c === "x" || c === "u" || c === "U") {
      const cp = this.hex(f, c);
      if (cp === 10 && !inClass) this.newline = true;
      return inClass ? { js: lit(cp), literal: cp } : { js: this.ci(f, lit(cp)), size: literalSize(cp, f) };
    }
    if (c === "p" || c === "P") {
      const js = this.unicodeClass(f, c === "P");
      return inClass ? { js, size: propertySize(js) } : { js: this.ci(f, js), size: propertySize(js) };
    }
    if (PERL[c] !== undefined) {
      this.i++;
      const js = PERL[c] ?? "";
      return inClass ? { js, size: PERL_SIZE[c] } : { js: this.ci(f, js), size: PERL_SIZE[c] };
    }
    this.i++;
    if (isEscapeable(c)) {
      const cp = c.codePointAt(0) ?? 0;
      return inClass ? { js: lit(cp), literal: cp } : { js: this.ci(f, lit(cp)), size: literalSize(cp, f) };
    }
    const special: Record<string, number> = { a: 7, f: 12, t: 9, n: 10, r: 13, v: 11 };
    if (special[c] !== undefined) {
      const cp = special[c] ?? 0;
      if (cp === 10 && !inClass) this.newline = true;
      return inClass ? { js: lit(cp), literal: cp } : { js: lit(cp), size: SIZE.literal };
    }
    const nw = `(?!${RUST_WORD})`;
    const w = `(?=${RUST_WORD})`;
    const pw = `(?<=${RUST_WORD})`;
    const npw = `(?<!${RUST_WORD})`;
    let js: string;
    switch (c) {
      case "A":
        js = "^";
        break;
      case "z":
        js = "$";
        break;
      case "b":
        js = this.specialBoundary(f) ?? `(?:${pw}${nw}|${npw}${w})`;
        break;
      case "B":
        js = `(?:${pw}${w}|${npw}${nw})`;
        break;
      case "<":
        js = `(?:${npw}${w})`;
        break;
      case ">":
        js = `(?:${pw}${nw})`;
        break;
      default:
        return fail(E.escapeUnrecognized);
    }
    if (inClass) fail(E.classEscapeInvalid);
    return { js };
  }

  /** maybe_parse_special_word_boundary: \b{start}, \b{end}, \b{start-half}, \b{end-half}; else a repetition follows. */
  private specialBoundary(f: Flags): string | undefined {
    if (this.eof() || this.char() !== "{") return undefined;
    const save = this.i;
    if (!this.bumpAndSpace(f)) fail(E.specialOrRepEof);
    const valid = (ch: string) => /[A-Za-z-]/.test(ch);
    if (!valid(this.char())) {
      this.i = save;
      return undefined;
    }
    let name = "";
    while (!this.eof() && this.char() !== "}") {
      name += this.char();
      if (!this.bumpAndSpace(f)) fail(E.specialOrRepEof);
      if (this.char() !== "}" && !valid(this.char())) fail(E.specialUnclosed);
    }
    if (this.eof()) fail(E.specialOrRepEof);
    this.i++;
    const nw = `(?!${RUST_WORD})`;
    const w = `(?=${RUST_WORD})`;
    const pw = `(?<=${RUST_WORD})`;
    const npw = `(?<!${RUST_WORD})`;
    const kinds: Record<string, string> = { start: `(?:${npw}${w})`, end: `(?:${pw}${nw})`, "start-half": `(?:${npw})`, "end-half": `(?:${nw})` };
    return kinds[name] ?? fail(E.specialUnrecognized);
  }

  /** parse_hex: \xHH, \uHHHH, \UHHHHHHHH or any of them braced. */
  private hex(f: Flags, kind: string): number {
    if (!this.bumpAndSpace(f)) fail(E.escapeEof);
    let digits = "";
    if (this.char() === "{") {
      while (this.bumpAndSpace(f) && this.char() !== "}") {
        if (!isHex(this.char())) fail(E.hexInvalidDigit);
        digits += this.char();
      }
      if (this.eof()) fail(E.escapeEof);
      if (digits === "") fail(E.hexEmpty);
      this.i++;
    } else {
      const n = kind === "x" ? 2 : kind === "u" ? 4 : 8;
      for (let k = 0; k < n; k++) {
        if (k > 0 && !this.bumpAndSpace(f)) fail(E.escapeEof);
        if (!isHex(this.char())) fail(E.hexInvalidDigit);
        digits += this.char();
      }
      this.bumpAndSpace(f);
    }
    const cp = digits.length > 8 ? Infinity : parseInt(digits, 16);
    if (!(cp <= 0x10ffff) || (cp >= 0xd800 && cp <= 0xdfff)) fail(E.hexInvalid);
    return cp;
  }

  /** parse_unicode_class: \pL, \p{Name}, \p{name=value}; the translation's lookup. */
  private unicodeClass(f: Flags, negated: boolean): string {
    if (!this.bumpAndSpace(f)) fail(E.escapeEof);
    let name: string;
    if (this.char() === "{") {
      name = "";
      for (;;) {
        if (!this.bumpAndSpace(f)) fail(E.escapeEof);
        if (this.char() === "}") break;
        name += this.char();
      }
      this.i++;
    } else {
      name = this.char();
      this.i++;
    }
    let neg = negated;
    if (name.includes("!=")) neg = !neg;
    // The property is looked up by the translation, after the parse and the nest limit: the
    // first unknown one is kept until then, and the parse goes on.
    let prop: string | undefined;
    try {
      prop = jsProperty(name.replace("!=", "="));
    } catch (e) {
      if (!(e instanceof RustRegexError)) throw e;
      this.translateErr ??= e.message;
      prop = "L";
    }
    return `\\${neg ? "P" : "p"}{${prop ?? ""}}`;
  }

  /** parse_set_class: '[' … ']', nested sets and && -- ~~ included. */
  private classOpen(f: Flags): Piece {
    // parse_set_class_open
    if (!this.bumpAndSpace(f)) fail(E.classUnclosed);
    let negated = false;
    if (this.char() === "^") {
      negated = true;
      if (!this.bumpAndSpace(f)) fail(E.classUnclosed);
    }
    const union: string[] = [];
    while (this.char() === "-") {
      union.push(lit(0x2d));
      if (!this.bumpAndSpace(f)) fail(E.classUnclosed);
    }
    if (union.length === 0 && this.char() === "]") {
      union.push(lit(0x5d));
      if (!this.bumpAndSpace(f)) fail(E.classUnclosed);
    }
    // The class's operands so far, joined by its operators; each one's nesting (its deepest nested class) and size.
    const operands: { op: string; items: string[]; depth: number }[] = [];
    let items = union;
    let depth = 0;
    let unicodeSize = 0;
    let asciiItems = union.length;
    for (;;) {
      this.bumpSpace(f);
      if (this.eof()) fail(E.classUnclosed);
      const c = this.char();
      if (c === "[") {
        const ascii = this.asciiClass();
        if (ascii !== undefined) {
          items.push(ascii);
          asciiItems++;
          continue;
        }
        const nested = this.classOpen(f);
        items.push(nested.js);
        depth = Math.max(depth, nested.depth ?? 0);
        unicodeSize += nested.size ?? 0;
        continue;
      }
      if (c === "]") {
        this.i++;
        operands.push({ op: "", items, depth });
        break;
      }
      const op = c === "&" && this.peek() === "&" ? "&&" : c === "-" && this.peek() === "-" ? "--" : c === "~" && this.peek() === "~" ? "~~" : "";
      if (op) {
        this.i += 2;
        operands.push({ op, items, depth });
        items = [];
        depth = 0;
        continue;
      }
      const item = this.classRange(f);
      items.push(item.js);
      if (item.size) unicodeSize += item.size;
      else asciiItems++;
    }
    // NestLimiter: the bracketed class, a union of more than one item, and each operator count.
    const setDepth = (o: { items: string[]; depth: number }) => o.depth + (o.items.length > 1 ? 1 : 0);
    let nest = setDepth(operands[0] ?? { items: [], depth: 0 });
    for (let k = 1; k < operands.length; k++) nest = Math.max(nest, setDepth(operands[k] ?? { items: [], depth: 0 })) + 1;
    const size = negated && unicodeSize === 0 ? SIZE.negatedAscii : unicodeSize + asciiItems * (f.i ? SIZE.foldedAscii : SIZE.ascii);
    // An operand is a union; operators apply left to right.
    // A class of nothing but a line break is that literal.
    if (!negated && operands.length === 1 && (operands[0]?.items ?? []).every((x) => x === lit(10))) this.newline = true;
    const set = (xs: string[]) => `[${xs.join("")}]`;
    let js = set(operands[0]?.items ?? []);
    for (let k = 1; k < operands.length; k++) {
      const op = operands[k - 1]?.op ?? "";
      const rhs = set(operands[k]?.items ?? []);
      js = op === "&&" ? `[${js}&&${rhs}]` : op === "--" ? `[${js}--${rhs}]` : `[[${js}--${rhs}][${rhs}--${js}]]`;
    }
    return { js: negated ? `[^${js.slice(1, -1) || ""}]`.replace(/^\[\^\]$/, "[^]") : js, depth: nest + 1, size };
  }

  /** maybe_parse_ascii_class: [:name:] or [:^name:]; undefined (nothing consumed) when it is not one. */
  private asciiClass(): string | undefined {
    const save = this.i;
    const parsed = (): string | undefined => {
      if (!this.bump() || this.char() !== ":") return undefined;
      if (!this.bump()) return undefined;
      let negated = false;
      if (this.char() === "^") {
        negated = true;
        if (!this.bump()) return undefined;
      }
      const start = this.i;
      while (this.char() !== ":" && this.bump()) {
        /* the name */
      }
      if (this.eof()) return undefined;
      const name = this.s.slice(start, this.i).join("");
      if (!this.bumpIf(":]")) return undefined;
      const body = ASCII_CLASSES[name];
      if (body === undefined) return undefined;
      return negated ? `[^${body}]` : `[${body}]`;
    };
    const out = parsed();
    if (out === undefined) this.i = save;
    return out;
  }

  /** parse_set_class_range: an item, or a range of two literals. */
  private classRange(f: Flags): ClassItem {
    const a = this.classItem(f);
    this.bumpSpace(f);
    if (this.eof()) fail(E.classUnclosed);
    const next = this.peekSpace(f);
    if (this.char() !== "-" || next === "]" || next === "-") return { js: a.js, ...(a.size ? { size: a.size } : {}) };
    if (!this.bumpAndSpace(f)) fail(E.classUnclosed);
    const b = this.classItem(f);
    if (a.literal === undefined || b.literal === undefined) fail(E.classRangeLiteral);
    if ((a.literal ?? 0) > (b.literal ?? 0)) fail(E.classRangeInvalid);
    return { js: `${a.js}-${b.js}` };
  }

  private classItem(f: Flags): ClassItem {
    if (this.char() === "\\") return this.escape(f, true);
    const cp = this.char().codePointAt(0) ?? 0;
    this.i++;
    return { js: lit(cp), literal: cp };
  }
}

/**
 * ripgrep's check of a pattern, and the source of a RegExp (flag v) that finds what it finds;
 * RustRegexError with regex-syntax's words when ripgrep refuses it.
 */
export function rustRegex(pattern: string, ignoreCase: boolean): string {
  // ripgrep compiles the pattern as (?:pattern).
  return new Parser(`(?:${pattern})`).parse({ i: ignoreCase, m: true, s: false, U: false, x: false });
}
