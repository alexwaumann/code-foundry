/**
 * A new thread's provisional name, cut from its first message at once (the daemon's
 * internal/store/thread/provisional.go): the first line with a letter or digit, its
 * first sentence, at most 48 characters. The namer's title replaces it later.
 */

const MAX_PROVISIONAL_NAME = 48;
const ELLIPSIS = "…";

const COMPOSER_TOKEN = /(!?)\[([^[\]\n]*)\]\(cf-[a-z][a-z0-9-]*:\/\/[^\s()]*\)/g;
const PROJECTED_ATTACHMENT = /\[(?:Image|PDF): [^[\]\n]*\]/g;
const PROJECTED_REF = /@cf-[a-z][a-z0-9-]*:\/\/[^\s/]*\/?(\S*)/g;
const REF_LINE = /#L([1-9][0-9]{0,8})$/;
const LINE_MARKER = /^(?:#{1,6}|[0-9]+[.)]) /;

/** unicode.IsSpace's runes (strings.Fields): JS's \s also takes U+FEFF, which Go keeps. */
const SPACES = /\p{White_Space}+/u;
/** strings.TrimSpace: JS's trim also takes U+FEFF. */
export const trimSpace = (s: string) => s.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");

const isLetterOrNumber = (s: string) => /[\p{L}\p{N}]/u.test(s);

/** refLabel: a projected file reference as its base name (and :line). */
function refLabel(input: string): string {
  let raw = input;
  let line = "";
  const m = REF_LINE.exec(raw);
  if (m) {
    line = `:${m[1] ?? ""}`;
    raw = raw.slice(0, m.index);
  }
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // as it is
  }
  const dir = raw.endsWith("/");
  if (dir) raw = raw.slice(0, -1);
  const i = raw.lastIndexOf("/");
  if (i >= 0) raw = raw.slice(i + 1);
  if (raw && dir) raw += "/";
  if (raw && !dir) raw += line;
  return raw;
}

/** provisionalLine: a line without list or heading markers, "" when it has no letter or digit or opens a fence. */
function provisionalLine(input: string): string {
  // eslint-disable-next-line no-control-regex
  let line = input.replace(/[\u0000-\u001f\u007f-\u009f�]/g, " ").split(SPACES).filter(Boolean).join(" ");
  if (line.startsWith("```") || line.startsWith("~~~")) return "";
  for (;;) {
    let trimmed = line.replace(LINE_MARKER, "");
    for (const p of [">", "- ", "* ", "+ "]) trimmed = trimSpace(trimmed.startsWith(p) ? trimmed.slice(p.length) : trimmed);
    if (trimmed === line) break;
    line = trimmed;
  }
  return isLetterOrNumber(line) ? line : "";
}

function abbreviation(word: string): boolean {
  if (["etc", "vs", "approx", "mr", "mrs", "ms", "dr", "no", "fig", "cf"].includes(word.toLowerCase())) return true;
  if (!word.includes(".")) return false;
  // len(seg): its UTF-8 bytes.
  return word.split(".").every((seg) => new TextEncoder().encode(seg).length <= 3 && !/[^\p{L}]/u.test(seg));
}

/** firstSentence. */
function firstSentence(input: string): string {
  let line = input;
  const chars = Array.from(line);
  let offset = 0;
  for (const r of chars) {
    const i = offset;
    offset += r.length;
    if (!".!?。！？".includes(r)) continue;
    const next = offset;
    const fullWidth = r === "。" || r === "！" || r === "？";
    if (!fullWidth && (next >= line.length || line[next] !== " ")) continue;
    const head = line.slice(0, i);
    const word = head.slice(head.lastIndexOf(" ") + 1);
    if (!fullWidth && (!head.includes(" ") || (r === "." && abbreviation(word)))) continue;
    line = line.slice(0, next);
    break;
  }
  return line.replace(/[.:;, 。：；，]+$/u, "");
}

/** truncateName: at most 48 characters, cut at a word when one is far enough in. */
function truncateName(s: string): string {
  const runes = Array.from(s);
  if (runes.length <= MAX_PROVISIONAL_NAME) return s;
  const limit = MAX_PROVISIONAL_NAME - 1;
  const midWord = runes.slice(0, clusterStart(runes, limit)).join("");
  let cut = runes.slice(0, limit).join("");
  if (runes[limit] !== " ") {
    const sp = cut.lastIndexOf(" ");
    cut = sp > 0 && Array.from(cut.slice(0, sp)).length >= Math.floor(limit / 2) ? cut.slice(0, sp) : midWord;
  }
  const tail = Array.from(cut);
  const trims = (r: string) => /\p{White_Space}/u.test(r) || (/\p{P}/u.test(r) && r !== ")" && r !== '"');
  while (tail.length > 0 && trims(tail[tail.length - 1] ?? "")) tail.pop();
  cut = tail.join("");
  if (!cut) cut = midWord;
  return cut + ELLIPSIS;
}

/**
 * clusterStart: a cut before rune end moved back to the start of the character there, so
 * combining marks, an emoji's modifiers, variation selectors, tags or ZWJ sequence, and a
 * flag's pair of regional indicators stay whole; end itself when nothing would be left.
 */
function clusterStart(runes: readonly string[], end: number): number {
  const cp = (r: string) => r.codePointAt(0) ?? 0;
  const extend = (r: string) => {
    const c = cp(r);
    return /^\p{M}$/u.test(r) || c === 0x200d || (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0x1f3fb && c <= 0x1f3ff) || (c >= 0xe0020 && c <= 0xe007f);
  };
  const regional = (r: string) => cp(r) >= 0x1f1e6 && cp(r) <= 0x1f1ff;
  let i = end;
  while (i > 0) {
    const next = runes[i] ?? "";
    if (extend(next) || runes[i - 1] === "\u200d") {
      i--;
      continue;
    }
    if (regional(next)) {
      // A flag is a pair: the cut splits one when an odd run of indicators ends here.
      let k = 0;
      for (let j = i; j > 0 && regional(runes[j - 1] ?? ""); j--) k++;
      if (k % 2 === 1) i--;
    }
    break;
  }
  return i === 0 ? end : i;
}

/** provisionalName: from the composer's text when it has one, else the message's; "" when nothing names it. */
export function provisionalName(composer: string, text: string): string {
  let src = trimSpace(composer) === "" ? text : composer;
  src = src.replace(COMPOSER_TOKEN, (_tok, bang: string, label: string) => (bang === "!" ? " " : label));
  src = src.replace(PROJECTED_ATTACHMENT, " ");
  src = src.replace(PROJECTED_REF, (_tok, path: string) => refLabel(path));
  for (const line of src.split("\n")) {
    const l = provisionalLine(line);
    if (l) return truncateName(firstSentence(l));
  }
  return "";
}
