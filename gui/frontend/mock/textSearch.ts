/**
 * FilesystemService.SearchText for the mock daemon, as internal/textsearch
 * (docs/notes/file-search-4-text-rpc.md): the same file set as SearchFiles (a project's mock
 * files plus the ignored files its patterns include, marked), the same query rules (literal
 * text with smart case; match case, whole word, regex), caps, cut lines, code-point ranges,
 * order (sources as sent, a source's files by path in UTF-8 byte order) and summary. Files
 * with a NUL are binary and skipped.
 *
 * A regex is checked and translated as ripgrep's Rust syntax (mock/rustRegex.ts), so a
 * refused one has regex-syntax's words. Where it differs from ripgrep: whole word is a
 * lookaround on Rust's Unicode \w rather than ripgrep's rewrite of the pattern; there is no
 * timeout (the delay control below stands in for a slow search). Contents come from
 * POST /__mock/text, else the mock disk (mock/files.ts: code-foundry's README.md and the
 * other fixtures), else DEFAULT_TEXT, else one line naming the file.
 *
 *   POST /__mock/text?project=repo-cf&path=src/a.ts&text=…   (a file's contents for text search;
 *                                                 several: repeat path= and text= pairs; reset forgets)
 *   POST /__mock/text/delay?ms=300               (each message of the stream waits this long; reset: 0)
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { smartCaseSensitive } from "../src/lib/textQuery";
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { SearchTextResponseSchema, TextFileMatchSchema, TextLineMatchSchema } from "../src/gen/codefoundry/v1/filesystem_pb";
import { RUST_WORD, RustRegexError, rustRegex } from "./rustRegex";
import { ignoredAt, ignoredFiles } from "./includeIgnored";
import { completionCalls, resolveSources, sourceEntries, sourcesIncludeCapped, type CompletionProject, type SearchSource } from "./filesystem";

type ResponseInit = MessageInitShape<typeof SearchTextResponseSchema>;
type FileInit = MessageInitShape<typeof TextFileMatchSchema>;
type LineInit = MessageInitShape<typeof TextLineMatchSchema>;

/** textsearch.DefaultLimits, MaxQueryChars and cutContext. */
export const TEXT_LIMITS = { fileLines: 50, countLines: 999, totalLines: 2000, lineChars: 300, maxQueryChars: 500, cutContext: 40, maxSources: 16 };

/** The contents of DEFAULT_FILES (mock/filesystem.ts) when nothing else sets them. */
export const DEFAULT_TEXT: Readonly<Record<string, string>> = {
  "README.md": "# Project\n\nRun the app with `make dev`.\nSee docs/notes for decisions.\n",
  "package.json": '{\n  "name": "app",\n  "scripts": { "dev": "vite", "test": "vitest" }\n}\n',
  "src/index.ts": 'import { Composer } from "./components/Composer";\n\nexport function main(): void {\n  render(Composer);\n}\n',
  "src/components/Composer.tsx": "export function Composer() {\n  const [text, setText] = useState(\"\");\n  return <textarea value={text} onChange={(e) => setText(e.target.value)} />;\n}\n",
  "src/components/ThreadRow.tsx": "export function ThreadRow({ name }: { name: string }) {\n  return <div className=\"row\">{name}</div>;\n}\n",
  "docs/notes/x.md": "# Notes\n\nTODO: write the composer notes.\n",
  ".claude/skills/review/SKILL.md": "---\nname: review\ndescription: Review the diff against the base branch.\n---\n",
  ".claude/skills/deploy/SKILL.md": "---\nname: deploy\ndescription: Ship the current branch to staging.\n---\n",
  ".env": "API_URL=http://localhost:8080\n",
  ".env.local": "API_TOKEN=dev-token-123\n",
  "src/.env.test": "API_URL=http://localhost:9999\n",
};

/** Contents set by POST /__mock/text: project id → path → text. */
const textByProject = new Map<string, Map<string, string>>();
let delayMs = 0;

export function setMockText(projectId: string, path: string, text: string): void {
  let m = textByProject.get(projectId);
  if (!m) {
    m = new Map<string, string>();
    textByProject.set(projectId, m);
  }
  m.set(path, text);
}

export function setTextDelay(ms: number): void {
  delayMs = ms;
}

export function resetText(): void {
  textByProject.clear();
  delayMs = 0;
}

/** The SearchText request fields the mock reads. */
export interface TextSearchRequest {
  sources: readonly SearchSource[];
  query: string;
  matchCase: boolean;
  wholeWord: boolean;
  regex: boolean;
}

function invalid(msg: string): ConnectError {
  return new ConnectError(msg, Code.InvalidArgument);
}

/** textsearch.Query.CaseSensitive: match case, or an upper-case letter (in a regex, not one after a backslash). Shared with the GUI's preview. */
export function caseSensitive(text: string, matchCase: boolean, regex: boolean): boolean {
  return smartCaseSensitive(text, matchCase, regex);
}

/** An odd run of backslashes ends s. */
function trailingBackslash(s: string): boolean {
  let n = 0;
  for (let i = s.length - 1; i >= 0 && s[i] === "\\"; i--) n++;
  return n % 2 === 1;
}

/** The query as a global RegExp, or InvalidArgument as the daemon words it. */
export function compileQuery(req: Pick<TextSearchRequest, "query" | "matchCase" | "wholeWord" | "regex">): RegExp {
  const { query } = req;
  const n = Array.from(query).length;
  if (n > TEXT_LIMITS.maxQueryChars) throw invalid(`the query is ${String(n)} characters long, at most ${String(TEXT_LIMITS.maxQueryChars)}`);
  if (/[\n\r]/.test(query)) throw invalid("the query is more than one line");
  if (query.includes("\0")) throw invalid("the query holds a NUL character");
  if (req.regex && trailingBackslash(query)) throw invalid("invalid regular expression: it ends with a lone \\ (write \\\\ for a backslash)");
  const ignoreCase = !caseSensitive(query, req.matchCase, req.regex);
  let source: string;
  if (req.regex) {
    try {
      source = rustRegex(query, ignoreCase);
    } catch (err) {
      if (err instanceof RustRegexError) throw invalid(`invalid regular expression: ${err.message}`);
      throw err;
    }
  } else {
    source = Array.from(query, (c) => (/[0-9A-Za-z]/.test(c) ? c : `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`)).join("");
    if (ignoreCase) source = `(?i:${source})`;
  }
  if (req.wholeWord) source = `(?<!${RUST_WORD})(?:${source})(?!${RUST_WORD})`;
  return new RegExp(source, "gv");
}

/** UTF-8 byte order, as Go compares strings. */
function byteCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

/** textsearch.makeLine: a line's code-point ranges (none empty), cut to lineChars around the first match. */
export function cutLine(line: string, ranges: { start: number; end: number }[], lineChars = TEXT_LIMITS.lineChars): LineInit {
  const cps = Array.from(line);
  const n = cps.length;
  if (n <= lineChars) return { text: line, ranges, cutStart: false, cutEnd: false };
  const first = ranges[0]?.start ?? 0;
  let from = Math.max(first - Math.min(TEXT_LIMITS.cutContext, Math.floor(lineChars / 3)), 0);
  from = Math.max(Math.min(from, n - lineChars), 0);
  const to = from + lineChars;
  const kept = ranges
    .filter((r) => r.start < to && r.end > from)
    .map((r) => ({ start: Math.max(r.start, from) - from, end: Math.min(r.end, to) - from }));
  return { text: cps.slice(from, to).join(""), ranges: kept, cutStart: from > 0, cutEnd: to < n };
}

/**
 * The matches of re in one line, as code-point ranges. As Rust's regex, an empty match right
 * where a match ended is not one.
 */
function lineRanges(re: RegExp, line: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  re.lastIndex = 0;
  let lastEnd = -1;
  // Code points before a UTF-16 offset, counted onward from the last one (matches come in order),
  // so a pattern matching everywhere stays linear in the line.
  let unit = 0;
  let cp = 0;
  const cpsTo = (to: number) => {
    for (; unit < to; unit++) {
      const c = line.charCodeAt(unit);
      if (c < 0xdc00 || c > 0xdfff) cp++;
    }
    return cp;
  };
  for (let m = re.exec(line); m; m = re.exec(line)) {
    const start = cpsTo(m.index);
    const end = cpsTo(m.index + m[0].length);
    if (!(m[0] === "" && start === lastEnd)) out.push({ start, end });
    lastEnd = end;
    if (m[0] === "") re.lastIndex += (line.codePointAt(re.lastIndex) ?? 0) > 0xffff ? 2 : 1;
  }
  return out;
}

/**
 * What a checkout's file listing (sourceEntries) says is at abs, for the mock disk's reads
 * (mock/files.ts): a listed file's contents as text search reads them, "dir" for a folder it
 * implies, null for nothing listed.
 */
export function listedAt(projects: ReadonlyMap<string, CompletionProject>, abs: string, settingIncludes: readonly string[]): { text: string } | "dir" | null {
  for (const project of projects.values()) {
    for (const checkout of [project.path, ...(project.worktrees ?? []).map((w) => w.path)]) {
      if (!abs.startsWith(`${checkout}/`)) continue;
      const rel = abs.slice(checkout.length + 1);
      const e = sourceEntries({ project, checkout }, settingIncludes).find((x) => x.path === rel);
      if (e?.isDir) return "dir";
      if (e) return { text: textByProject.get(project.id)?.get(rel) ?? DEFAULT_TEXT[rel] ?? `// ${rel}\n` };
      // Ignored files are on disk whether or not search includes them.
      const ignored = project.git === false ? null : ignoredAt(project.id, rel);
      if (ignored === "dir") return "dir";
      if (ignored === "file") return { text: textByProject.get(project.id)?.get(rel) ?? DEFAULT_TEXT[rel] ?? `// ${rel}\n` };
    }
  }
  return null;
}

/** The names the listing and the ignored files put directly in the folder at abs of a checkout (a folder's entries). */
export function listedChildren(projects: ReadonlyMap<string, CompletionProject>, abs: string, settingIncludes: readonly string[]): string[] {
  const out = new Set<string>();
  for (const project of projects.values()) {
    for (const checkout of [project.path, ...(project.worktrees ?? []).map((w) => w.path)]) {
      if (abs !== checkout && !abs.startsWith(`${checkout}/`)) continue;
      const rel = abs === checkout ? "" : abs.slice(checkout.length + 1);
      const paths = sourceEntries({ project, checkout }, settingIncludes).map((e) => e.path);
      if (project.git !== false) paths.push(...ignoredFiles(project.id));
      for (const p of paths) {
        if (rel !== "" && !p.startsWith(`${rel}/`)) continue;
        out.add((rel === "" ? p : p.slice(rel.length + 1)).split("/")[0] ?? "");
      }
    }
  }
  out.delete("");
  return [...out];
}

/**
 * SearchText's messages: one per source with files, then the summary. readDisk reads the mock
 * disk (mock/files.ts) by absolute path, and hidden leaves files out by theirs.
 */
export function searchTextMessages(
  projects: ReadonlyMap<string, CompletionProject>,
  req: TextSearchRequest,
  settingIncludes: readonly string[],
  readDisk: (abs: string) => string | null,
  hidden: (abs: string) => boolean = () => false,
): ResponseInit[] {
  const started = Date.now();
  if (req.sources.length === 0) throw invalid("sources is required");
  if (req.sources.length > TEXT_LIMITS.maxSources) throw invalid(`${String(req.sources.length)} sources, at most ${String(TEXT_LIMITS.maxSources)}`);
  const sources = resolveSources(projects, req.sources);
  const re = compileQuery(req);
  completionCalls.push(`text ${sources.map((s) => s.project.id).join(",")} ${req.query}`);
  const sum = { lines: 0, files: 0, truncated: false, fileCapped: false, totalCapped: false, timedOut: false, caseSensitive: caseSensitive(req.query, req.matchCase, req.regex), elapsedMs: 0n, includedCapped: sourcesIncludeCapped(sources, settingIncludes) };
  const out: ResponseInit[] = [];
  if (req.query !== "") {
    search: for (const src of sources) {
      const files: FileInit[] = [];
      const entries = sourceEntries(src, settingIncludes)
        .filter((e) => !e.isDir && !hidden(`${src.checkout}/${e.path}`))
        .sort((a, b) => byteCompare(a.path, b.path));
      for (const e of entries) {
        const text = textByProject.get(src.project.id)?.get(e.path) ?? readDisk(`${src.checkout}/${e.path}`) ?? DEFAULT_TEXT[e.path] ?? `// ${e.path}\n`;
        if (text.includes("\0")) continue;
        const lines: LineInit[] = [];
        let count = 0;
        const all = text.split("\n");
        if (all.at(-1) === "") all.pop();
        for (const [i, raw] of all.entries()) {
          const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
          const ranges = lineRanges(re, line);
          if (ranges.length === 0) continue;
          count++;
          // An empty match marks nothing: the line matched, with no range for it.
          if (lines.length < TEXT_LIMITS.fileLines) lines.push({ line: i + 1, ...cutLine(line, ranges.filter((r) => r.end > r.start)) });
          if (count > TEXT_LIMITS.countLines) break;
        }
        if (lines.length === 0) continue;
        const room = TEXT_LIMITS.totalLines - sum.lines;
        if (room <= 0) {
          sum.totalCapped = true;
          break;
        }
        if (count > lines.length) sum.fileCapped = true;
        if (lines.length > room) {
          lines.length = room;
          sum.totalCapped = true;
        }
        files.push({
          projectId: src.project.id,
          checkout: src.checkout,
          path: e.path,
          ignored: e.ignored,
          lines,
          lineCount: Math.min(count, TEXT_LIMITS.countLines),
          lineCountCapped: count > TEXT_LIMITS.countLines,
        });
        sum.files++;
        sum.lines += lines.length;
      }
      if (files.length > 0) out.push({ files });
      if (sum.totalCapped || sum.lines >= TEXT_LIMITS.totalLines) {
        sum.totalCapped ||= src !== sources.at(-1);
        break search;
      }
    }
  }
  sum.truncated = sum.fileCapped || sum.totalCapped || sum.timedOut;
  sum.elapsedMs = BigInt(Date.now() - started);
  out.push({ summary: sum });
  return out;
}

/** The stream: searchTextMessages, each after the delay control's wait; it ends when signal aborts. */
export async function* searchText(
  projects: ReadonlyMap<string, CompletionProject>,
  req: TextSearchRequest,
  settingIncludes: readonly string[],
  readDisk: (abs: string) => string | null,
  signal: AbortSignal,
  hidden?: (abs: string) => boolean,
): AsyncGenerator<ResponseInit> {
  const messages = searchTextMessages(projects, req, settingIncludes, readDisk, hidden);
  for (const m of messages) {
    if (delayMs > 0) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, delayMs);
        signal.addEventListener("abort", () => {
          clearTimeout(t);
          resolve();
        }, { once: true });
      });
    }
    if (signal.aborted) return;
    yield m;
  }
}
