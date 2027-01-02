/**
 * FilesystemService.ReadFile, and the comparisons diff.get, diff.file and git.log read, for the
 * mock daemon (the File and Diff tabs). A small fixed disk in the code-foundry main worktree (a
 * README, a TypeScript file, HTML pages, images, PDFs and a folder), and every changed file
 * of a worktree detail (mock/github.ts) on both sides: its old side derived from the new one
 * by its status letter. Anything else is not found.
 *
 *   POST /__mock/fs/write?path=…&text=…   (a file's new contents on disk; reset restores the fixtures)
 *   POST /__mock/fs/link?path=…&real=…    (ReadFile says a link leads from the path to real; reset forgets it)
 *   GET  /__mock/fs/text?path=…           ({ text }: a file's contents on disk, null when absent)
 *   POST /__mock/fs/log?path=…&bytes=N    (a generated log of N bytes at path, default
 *                                          ~/src/code-foundry/logs/big.log and 3 MiB: a page's tail read's)
 *
 * Video and audio (docs/media/clip.mp4, docs/media/tone.m4a, from mock/media/) read as media
 * with no bytes and stream from GET /media/<grant>/<name> (StreamFile; mock/media.ts).
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import type { PreviewFileResponseSchema, ReadFileResponseSchema, StreamFileResponseSchema } from "../src/gen/codefoundry/v1/filesystem_pb";
import { DiffSourceKind, type CompareWorktreeResponseSchema, type DiffSource, type GetWorktreeCompareFileResponseSchema } from "../src/gen/codefoundry/v1/project_pb";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { comparePath as checkedPath } from "../src/lib/repoPath";
import { HOME } from "./filesystem";
import { cleanPath } from "./ghRules";
import { goQuote } from "./invoke";
import type { MockGrant } from "./fileGrants";
import { checkPageRead, cleanAbs, escapePath, escapeSegment, guarded, inConfigHome, inGitDir, inTemp, invalidArg, keptFromThreads, mediaType, readable, resolveReadPath, scopeOK, systemReal, within } from "./fsRules";
import { WELCOME_PAGE } from "./pages";
import { mockLog } from "./media";
import { UNPLAYABLE_WEBM } from "./mediaPlayer";
import { MERMAID_FILES } from "./mermaid";
import { DAEMON_LOG, TEST_RUN } from "./logs";
import { patchFixtures } from "./patches";
import { pagelibPages } from "./pagelib";
import { tableFiles } from "./tables";
import { testPdf } from "./pdf";
import { fixturePng } from "./png";
import { MockUnsaved } from "./unsaved";

type ReadInit = MessageInitShape<typeof ReadFileResponseSchema>;
/** A write (fsx.Writer.Write): the file at path, under baseDir when it is relative. */
export interface WriteRequest {
  baseDir: string;
  path: string;
  contents: Uint8Array;
  /** The version the writer had (modifiedAt and size, or etag): another there is a conflict. */
  modifiedAt: bigint;
  size: bigint;
  force: boolean;
  create: boolean;
  etag?: string;
  anywhere?: boolean;
}

/** What a write did: conflict when nothing was written, with the version that is there. */
interface WriteInit {
  resolvedPath?: string;
  modifiedAt?: bigint;
  size?: bigint;
  conflict?: boolean;
  notFound?: boolean;
}
type PreviewInit = MessageInitShape<typeof PreviewFileResponseSchema>;
type StreamInit = MessageInitShape<typeof StreamFileResponseSchema>;
type CompareInit = MessageInitShape<typeof CompareWorktreeResponseSchema>;
/** A commit of a comparison, as git.log gives one (mock/gitLog.ts). */
export interface CompareCommit {
  sha: string;
  shortSha: string;
  subject: string;
  authoredAt: Date;
  /** The first parent; empty for a root commit. */
  parent: string;
}
/** The commits of a comparison, newest first, or why there are none. */
interface CompareLog {
  commits: CompareCommit[];
  error?: string;
}

/** A side the Commits list set: a full sha. */
const isCommit = (s: CompareSide): boolean => s?.kind === DiffSourceKind.REF && s.ref.length === 40;
type CompareFileInit = MessageInitShape<typeof GetWorktreeCompareFileResponseSchema>;
/** One side of a comparison request; unset is that side's default. */
type CompareSide = DiffSource | undefined;

/** What the detail fixtures say about a changed file (mock/github.ts FileInit). */
export interface ChangedFile {
  path: string;
  status: string;
  oldPath?: string;
  binary?: boolean;
  uncommitted?: boolean;
  added?: number;
  deleted?: number;
  /** Both, when they differ. */
  baseMode?: string;
  headMode?: string;
}

/** A worktree's detail as far as diffs need it. */
export interface DetailFiles {
  projectId: string;
  baseRef?: string;
  files?: ChangedFile[];
}

const CF = `${HOME}/src/code-foundry`;
const MiB = 1024 * 1024;
const enc = new TextEncoder();
/** 2×2 PNG (two opaque, two transparent pixels). */
const PNG = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVQIW2P8z8DwnwEIGBkZGRgYGAA2sAQB7sfJ5gAAAABJRU5ErkJggg==", "base64"),
);
/** The daemon's caps: at most 1 MiB of a text file, at most 32 MiB of anything else. */
const TEXT_MAX = MiB;
const READ_MAX = 32 * MiB;
/** The 2×2 PNG grown past 1 MiB with bytes after its end, which decoders ignore: whole only under the larger cap. */
const BIG_PNG = (() => {
  const b = new Uint8Array(Math.round(1.5 * MiB));
  b.set(PNG);
  return b;
})();

const README_OLD = `# code-foundry

Run fleets of Claude Code threads across git worktrees.

## Build

\`\`\`sh
make build
\`\`\`
`;

export const README = `# code-foundry

Run fleets of **Claude Code** threads across git worktrees, from one window.

![logo](docs/logo.png)

## Build

\`\`\`sh
make build
make check
\`\`\`

## Layout

| Path | What |
| --- | --- |
| \`internal/\` | the daemon |
| \`gui/\` | the window |

- [x] File tab
- [ ] Path chips

See [the plan](https://example.com/plan) for what comes next.
`;

export const APP_TS = Array.from({ length: 80 }, (_, i) => {
  const n = i + 1;
  if (n === 1) return `import { createServer } from "node:http";`;
  if (n === 3) return `/** Starts the app on a port. */`;
  if (n === 42) return `export function handler(req: Request): Response {`;
  if (n === 43) return `  return new Response("hello from line 43");`;
  if (n === 44) return `}`;
  return n % 10 === 0 ? `// section ${String(n / 10)}` : `const value${String(n)} = ${String(n)} * 2;`;
}).join("\n") + "\n";

/** An SVG (the File tab's Image | Source switch): a flame on a glow. */
export const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <radialGradient id="glow" cx="50%" cy="62%" r="45%">
      <stop offset="0" stop-color="#ff8a3d" stop-opacity="0.45"/>
      <stop offset="1" stop-color="#ff8a3d" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="flame" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffc24a"/>
      <stop offset="1" stop-color="#ff5a36"/>
    </linearGradient>
  </defs>
  <circle cx="256" cy="320" r="230" fill="url(#glow)"/>
  <path d="M262 64c-22 70-30 130-24 196-26-6-40-30-46-60-48 50-70 100-62 160 10 64 64 108 128 108s118-44 126-108c10-86-50-150-90-196-20-24-30-60-32-100z" fill="url(#flame)"/>
  <circle cx="256" cy="380" r="56" fill="#fff4d6"/>
</svg>
`;

export const PREVIEW_HTML = `<!doctype html>
<html><head><title>Preview</title><style>body{font-family:sans-serif;color:#123;margin:24px} h1{color:#0a6}</style></head>
<body>
<h1 id="title">Hello from the preview</h1>
<p>A paragraph with <strong>bold</strong> text. <a id="anchor" href="#title">Top</a> · <a id="sibling" href="../docs/logo.png">Logo</a></p>
<img id="local" src="logo.png" alt="local">
<button id="count" type="button">0 clicks</button>
<script>
document.getElementById("title").textContent = "script ran";
let n = 0;
document.getElementById("count").addEventListener("click", () => { n++; document.getElementById("count").textContent = n + " clicks"; });
</script>
</body></html>
`;

/**
 * The page the scripted thread's "html" state shows inline (mock/thread.ts): it links
 * /cf/v1/theme.css, paints with the --cf-* slots, and asks for its height with cf:resize, as
 * the skill tells the model to.
 */
export const INLINE_PAGE_HTML = `<!doctype html>
<html><head><title>Hello</title><link rel="stylesheet" href="/cf/v1/theme.css">
<style>
body{margin:0;padding:20px 24px;background:var(--cf-surface-raised);color:var(--cf-text);font-family:system-ui,sans-serif}
h1{margin:0 0 4px;font-size:20px} p{margin:0 0 14px;color:var(--cf-text-muted)}
button{background:var(--cf-accent);color:var(--cf-accent-foreground);border:0;border-radius:6px;padding:6px 14px;font:inherit;cursor:pointer}
</style></head>
<body>
<h1 id="hello">Hello</h1>
<p>A small page shown inline in the conversation.</p>
<button id="wave" type="button">Wave</button>
<script>
let n = 0;
document.getElementById("wave").addEventListener("click", () => { n++; document.getElementById("hello").textContent = "Hello x" + n; });
// The body's height, not documentElement.scrollHeight: that is never less than the frame's own height, so a page could only grow.
const ask = () => parent.postMessage({ type: "cf:resize", height: Math.ceil(document.body.getBoundingClientRect().height) }, "*");
addEventListener("load", ask);
new ResizeObserver(ask).observe(document.body);
// Follows the app's theme live (cf:theme), not only the slots /cf/v1/theme.css had at load,
// and acks it so the frame keeps the page (and its count) instead of reloading it.
addEventListener("message", (e) => {
  if (e.data?.type !== "cf:theme") return;
  document.documentElement.style.colorScheme = e.data.scheme;
  for (const [k, v] of Object.entries(e.data.vars)) document.documentElement.style.setProperty(k, v);
  parent.postMessage({ type: "cf:theme:ack" }, "*");
});
</script>
</body></html>
`;

/**
 * A page that only links /cf/v1/theme.css (no cf:theme listener): a theme switch reloads its
 * frame so it repaints, and its count starts again.
 */
export const PLAIN_PAGE_HTML = `<!doctype html>
<html><head><title>Plain</title><link rel="stylesheet" href="/cf/v1/theme.css">
<style>body{margin:0;padding:16px 24px;background:var(--cf-surface-raised);color:var(--cf-text);font-family:system-ui,sans-serif}</style></head>
<body><p id="plain">Stylesheet only</p><button id="tick" type="button">Tick</button>
<script>
let n = 0;
document.getElementById("tick").addEventListener("click", () => { n++; document.getElementById("plain").textContent = "Ticked " + n; });
addEventListener("load", () => parent.postMessage({ type: "cf:resize", height: Math.ceil(document.body.getBoundingClientRect().height) }, "*"));
</script>
</body></html>
`;

/**
 * A page that hard-codes its colours in a prefers-color-scheme block, as a page written for
 * a browser does: the frame's color-scheme makes it follow the app's scheme, not the
 * system's. #scheme says which one the page sees.
 */
export const SCHEME_PAGE_HTML = `<!doctype html>
<html><head><title>Scheme</title>
<style>
body{margin:0;padding:16px 24px;background:#ffffff;color:#111111;font-family:system-ui,sans-serif}
@media (prefers-color-scheme: dark){body{background:#101010;color:#eeeeee}}
</style></head>
<body><p id="scheme">?</p>
<script>
const m = matchMedia("(prefers-color-scheme: dark)");
const show = () => { document.getElementById("scheme").textContent = m.matches ? "sees dark" : "sees light"; };
show();
m.addEventListener("change", show);
addEventListener("load", () => parent.postMessage({ type: "cf:resize", height: Math.ceil(document.body.getBoundingClientRect().height) }, "*"));
</script>
</body></html>
`;

/**
 * A page with no stylesheet, no background and no cf:resize, taller than its card, so the
 * card scrolls inside: a wheel up over it at its top must scroll the thread, and it must
 * not show white while it loads or after.
 */
export const TALL_PAGE_HTML = `<!doctype html>
<html><head><title>Tall</title></head>
<body><h1 id="tall">A tall page</h1>
${Array.from({ length: 40 }, (_, i) => `<p>Line ${String(i + 1)} of a page longer than its card.</p>`).join("\n")}
</body></html>
`;

/** A page no thread owns that uses the bridge: it asks first (mock/board-page.html). */
export const BOARD_PAGE_HTML = readFileSync(new URL("./board-page.html", import.meta.url), "utf8");
/** Where it is: under home, in no project and no thread's pages directory. */
export const BOARD_PAGE = `${HOME}/notes/board.html`;

/** A page that calls Code Foundry through /cf/v1/bridge.js (mock/bridge-page.html). */
export const BRIDGE_PAGE_HTML = readFileSync(new URL("./bridge-page.html", import.meta.url), "utf8");

/**
 * A page with a misspelt verb and an undefined variable
 * (e2e/page-check.spec.ts): a page check reports both.
 */
export const CHECK_BROKEN_HTML = `<!doctype html>
<html><head><title>Broken</title><link rel="stylesheet" href="/cf/v1/theme.css"><script src="/cf/v1/bridge.js"></script></head>
<body><p>Threads</p>
<script>
cf.ready.then(() => cf.run("thraed.list")).catch(() => {});
const total = totl + 1;
</script>
</body></html>
`;

/** The page itself, from the pages skill (the one source the daemon embeds). */
const WELCOME_HTML = readFileSync(new URL("../../../internal/skills/files/code-foundry-pages/reference/welcome.html", import.meta.url), "utf8");

/**
 * A page with no thread that tries every other frame on screen: body[data-probe] lists "blocked" or
 * "reached" per sibling, from an opaque origin always "blocked".
 */
export const PROBE_PAGE_HTML = `<!doctype html>
<html><head><title>Probe</title></head>
<body><p id="probe">?</p>
<script>
const out = [];
for (let i = 0; i < parent.frames.length; i++) {
  const w = parent.frames[i];
  if (w === window) continue;
  try {
    void w.document.title;
    out.push("reached");
  } catch (e) {
    out.push("blocked");
  }
}
document.body.dataset.probe = out.join(",");
document.getElementById("probe").textContent = out.join(", ") || "no siblings";
</script>
</body></html>
`;

/** What a preview grant serves: the tree dir, or only file in it. */
interface Grant {
  dir: string;
  file: string;
}

interface Entry {
  data: Uint8Array;
  mime: string;
  binary?: boolean;
  /** The size on disk when it is more than the data (a truncated read). */
  size?: number;
  dir?: boolean;
  /** Video or audio: ReadFile returns no bytes, StreamFile a URL (binary too). */
  media?: boolean;
  /** When it was last written (unix ms); unset: two minutes before the read. */
  modifiedAt?: number;
  /** Its permission bits; unset: 0644 for a file, 0755 for a folder. */
  mode?: number;
}

/** filepath.Dir of an absolute path. */
const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";

/** fsx's mimeByExt: the types a name decides. */
const MIME_BY_EXT: Record<string, string> = {
  ".md": "text/markdown", ".markdown": "text/markdown", ".mdx": "text/markdown",
  ".html": "text/html", ".htm": "text/html",
  ".css": "text/css", ".csv": "text/csv", ".tsv": "text/tab-separated-values",
  ".txt": "text/plain", ".log": "text/plain",
  ".jsonl": "application/jsonl", ".ndjson": "application/jsonl",
  ".mmd": "text/vnd.mermaid", ".mermaid": "text/vnd.mermaid",
  ".patch": "text/x-diff", ".diff": "text/x-diff",
  ".js": "text/javascript", ".mjs": "text/javascript", ".cjs": "text/javascript", ".jsx": "text/javascript",
  ".ts": "text/typescript", ".mts": "text/typescript", ".cts": "text/typescript", ".tsx": "text/typescript",
  ".json": "application/json", ".jsonc": "application/json",
  ".xml": "application/xml", ".yaml": "application/yaml", ".yml": "application/yaml",
  ".toml": "application/toml", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".bmp": "image/bmp",
  ".tif": "image/tiff", ".tiff": "image/tiff", ".heic": "image/heic",
  ".pdf": "application/pdf", ".zip": "application/zip", ".gz": "application/gzip",
  ".wasm": "application/wasm", ".woff": "font/woff", ".woff2": "font/woff2",
  ".ttf": "font/ttf", ".otf": "font/otf",
};

/** fsx.DetectMIME: by the name's extension, else `sniffed` (what http.DetectContentType says of the fixture). */
export function detectMime(p: string, sniffed: string): string {
  const name = p.slice(p.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const ext = dot < 0 ? "" : name.slice(dot).toLowerCase();
  return MIME_BY_EXT[ext] ?? mediaType(p) ?? (sniffed || "text/plain; charset=utf-8");
}

/** fsx.TextMIME: text the viewer shows as source. */
function textMime(t: string): boolean {
  const base = t.split(";")[0] ?? "";
  return base.startsWith("text/") || ["application/json", "application/jsonl", "application/xml", "application/yaml", "application/toml", "image/svg+xml"].includes(base);
}

function text(s: string, mime = "text/plain; charset=utf-8"): Entry {
  return { data: enc.encode(s), mime };
}

const CLIP_MP4 = Uint8Array.from(readFileSync(new URL("./media/clip.mp4", import.meta.url)));
const TONE_M4A = Uint8Array.from(readFileSync(new URL("./media/tone.m4a", import.meta.url)));

/** The fixtures' modification time: fixed, so a stamp (size and time) changes only with a write. */
const FIXTURE_MTIME = Date.now() - 2 * 60_000;

/** fsx.RevisionOf (file.stat's etag): size, time and, for the inode of a file that was replaced, what is in it. */
export function etagOf(data: Uint8Array | undefined, modifiedAt: number | undefined): string {
  return `${String(data?.length ?? 0)}.${String(modifiedAt)}.${createHash("sha256").update(data ?? "").digest("hex").slice(0, 12)}`;
}

/** The mock's disk: a file under /tmp, /var or /etc is kept under /private, where macOS's links lead. */
class SystemDisk extends Map<string, Entry> {
  constructor(entries: Map<string, Entry>) {
    super();
    for (const [k, v] of entries) this.set(k, v);
  }

  override get(k: string): Entry | undefined {
    return super.get(systemReal(k));
  }

  override set(k: string, v: Entry): this {
    return super.set(systemReal(k), v);
  }

  override has(k: string): boolean {
    return super.has(systemReal(k));
  }

  override delete(k: string): boolean {
    return super.delete(systemReal(k));
  }
}

function fixtures(): Map<string, Entry> {
  return new Map<string, Entry>([
    [`${CF}/README.md`, text(README, "text/markdown")],
    [`${CF}/src/app.ts`, text(APP_TS, "text/typescript")],
    [`${CF}/docs/preview.html`, text(PREVIEW_HTML, "text/html")],
    [`${CF}/docs/hello.html`, text(INLINE_PAGE_HTML, "text/html")],
    [`${CF}/docs/plain.html`, text(PLAIN_PAGE_HTML, "text/html")],
    [`${CF}/docs/scheme.html`, text(SCHEME_PAGE_HTML, "text/html")],
    [`${CF}/docs/tall.html`, text(TALL_PAGE_HTML, "text/html")],
    [`${CF}/docs/bridge.html`, text(BRIDGE_PAGE_HTML, "text/html")],
    // Another file of the same page, under the same grant (e2e/bridge.spec.ts).
    [`${CF}/docs/bridge-next.html`, text(BRIDGE_PAGE_HTML, "text/html")],
    [`${CF}/docs/probe.html`, text(PROBE_PAGE_HTML, "text/html")],
    [`${CF}/docs/check-broken.html`, text(CHECK_BROKEN_HTML, "text/html")],
    // The page library's pages (mock/pagelib/; e2e/page-library.spec.ts).
    ...Object.entries(pagelibPages()).map(([name, html]): [string, Entry] => [`${CF}/docs/pagelib/${name}`, text(html, "text/html")]),
    // Outside every project, as the daemon places it (e2e/welcome-page.spec.ts).
    [WELCOME_PAGE, text(WELCOME_HTML, "text/html")],
    // Outside the checkout, so it is served under a grant of its own.
    [`${HOME}/elsewhere/bridge.html`, text(BRIDGE_PAGE_HTML, "text/html")],
    // A page no thread owns: it uses Code Foundry once the user trusts it (e2e/page-trust.spec.ts).
    [BOARD_PAGE, text(BOARD_PAGE_HTML, "text/html")],
    [`${CF}/docs/logo.png`, { data: PNG, mime: "image/png", binary: true }],
    [`${CF}/docs/logo.svg`, text(LOGO_SVG, "image/svg+xml")],
    ...Object.entries(MERMAID_FILES).map(([p, f]): [string, Entry] => [`${CF}/${p}`, text(f.text, f.mime)]),
    // Over 1 MiB, so they come back whole only because the File tab asks for more.
    [`${CF}/docs/photo.png`, { data: BIG_PNG, mime: "image/png", binary: true }],
    // A gallery's worth (e2e/gallery.spec.ts), and one that is no picture whatever its name says.
    ...Array.from({ length: 60 }, (_, i): [string, Entry] => [`${CF}/docs/shots/shot-${String(i + 1)}.png`, { data: PNG, mime: "image/png", binary: true }]),
    [`${CF}/docs/shots/large.png`, { data: fixturePng(1600, 1000), mime: "image/png", binary: true }],
    [`${CF}/docs/shots/broken.png`, { data: enc.encode("not a picture"), mime: "image/png", binary: true }],
    [`${CF}/docs/spec.pdf`, { data: Uint8Array.from(testPdf(3, Math.round(1.2 * MiB))), mime: "application/pdf", binary: true }],
    [`${CF}/docs`, { data: new Uint8Array(), mime: "", dir: true }],
    // Tiny real media WebKit decodes: 3 s of H.264 at 160×90, 2 s of AAC.
    [`${CF}/docs/media/clip.mp4`, { data: CLIP_MP4, mime: "video/mp4", binary: true, media: true }],
    [`${CF}/docs/media/tone.m4a`, { data: TONE_M4A, mime: "audio/mp4", binary: true, media: true }],
    [`${CF}/docs/media/broken.webm`, { data: UNPLAYABLE_WEBM, mime: "video/webm", binary: true, media: true }],
    // A log within the cap; POST /__mock/fs/log makes one over it.
    [`${CF}/logs/server.log`, text(mockLog(8 * 1024))],
    // The data previews' CSV, JSON and JSON Lines (mock/tables.ts).
    ...tableFiles().map(([path, s, mime]): [string, Entry] => [`${CF}/${path}`, text(s, mime)]),
    [`${CF}/logs/daemon.log`, text(DAEMON_LOG)],
    [`${CF}/logs/test-run.txt`, text(TEST_RUN)],
    ...patchFixtures().map(([rel, s]): [string, Entry] => [`${CF}/${rel}`, text(s, "text/x-diff")]),
    // A Mac's own files outside home, which the daemon finds there and refuses for where they are.
    ["/private/etc/hosts", text("##\n# Host Database\n##\n127.0.0.1\tlocalhost\n255.255.255.255\tbroadcasthost\n::1             localhost\n")],
    ["/private/etc/shells", text("/bin/bash\n/bin/csh\n/bin/dash\n/bin/ksh\n/bin/sh\n/bin/tcsh\n/bin/zsh\n")],
  ]);
}

/** A changed file's text on disk (its new side) when no fixture has it. */
function generated(path: string): string {
  const lines = Array.from({ length: 30 }, (_, i) => `line ${String(i + 1)} of ${path}`);
  lines[11] = `line 12 of ${path}, changed`;
  lines.splice(20, 0, `an added line in ${path}`);
  return lines.join("\n") + "\n";
}

/** The old side the status implies for a new side. */
function olderOf(path: string, now: string): string {
  if (path.endsWith("README.md")) return README_OLD;
  return now.replace(", changed", "").replace(`an added line in ${path}\n`, "");
}

/** A file's lines as git counts them: the last one counts without its newline. */
function linesOf(s: string): string[] {
  return s === "" ? [] : s.split(/(?<=\n)/);
}

/** git's binary test: a NUL in the first 8000 bytes. */
const binaryData = (d: Uint8Array) => d.subarray(0, 8000).includes(0);

/** `git diff --numstat` of two texts: the lines added and deleted by a shortest edit. */
function numstat(a: string, b: string): { added: number; deleted: number } {
  const x = linesOf(a);
  const y = linesOf(b);
  let s = 0;
  while (s < x.length && s < y.length && x[s] === y[s]) s++;
  let e = 0;
  while (e < x.length - s && e < y.length - s && x[x.length - 1 - e] === y[y.length - 1 - e]) e++;
  const m = x.slice(s, x.length - e);
  const n = y.slice(s, y.length - e);
  if (m.length * n.length > 4_000_000) return { added: n.length, deleted: m.length };
  let prev = new Uint32Array(n.length + 1);
  for (const xi of m) {
    const cur = new Uint32Array(n.length + 1);
    for (let j = 0; j < n.length; j++) cur[j + 1] = xi === n[j] ? (prev[j] ?? 0) + 1 : Math.max(prev[j + 1] ?? 0, cur[j] ?? 0);
    prev = cur;
  }
  const common = prev[n.length] ?? 0;
  return { added: n.length - common, deleted: m.length - common };
}

/** What git holds of a file written since the reset (null: nothing there), from the fixtures before its first write. */
interface Committed {
  worktree: string;
  rel: string;
  /** HEAD's version. */
  head: Uint8Array | null;
  /** The merge base's version. */
  base: Uint8Array | null;
  /** The fixture's row for it, if it listed one. */
  was?: ChangedFile;
}

const sameData = (a: Uint8Array | null, b: Uint8Array | null) => (a === null || b === null ? a === b : Buffer.from(a).equals(Buffer.from(b)));

/**
 * The detail's row for a written file as git derives it (project/detail.go mergeFiles): HEAD
 * against the working tree (uncommitted, the fixture's letter for a staged add, a rename or a
 * type change), else the merge base against HEAD (the branch's), counted merge base to
 * working tree; an untracked file only when the branch did not touch the path.
 */
function deriveRow(c: Committed, now: Uint8Array | null): ChangedFile | undefined {
  const keep = (l: string) => (c.was && c.was.status === l ? { ...(c.was.oldPath ? { oldPath: c.was.oldPath } : {}) } : undefined);
  let row: ChangedFile | undefined;
  if (!sameData(c.head, now)) {
    if (c.head === null) row = c.was?.uncommitted && c.was.status === "A" ? { path: c.rel, status: "A", uncommitted: true } : undefined;
    else if (now === null) row = { path: c.rel, status: "D", uncommitted: true };
    else {
      const l = c.was?.uncommitted && ["R", "T"].includes(c.was.status) ? c.was.status : "M";
      row = { path: c.rel, status: l, uncommitted: true, ...keep(l) };
    }
  }
  if (!row && !sameData(c.base, c.head)) {
    const l = c.base === null ? "A" : c.head === null ? "D" : c.was && !c.was.uncommitted ? c.was.status : "M";
    row = { path: c.rel, status: l, uncommitted: false, ...keep(l) };
  }
  if (!row && c.head === null && now !== null) row = { path: c.rel, status: "?", uncommitted: true };
  if (!row) return undefined;
  const from = row.status === "?" ? null : c.base;
  const binary = (from !== null && binaryData(from)) || (now !== null && binaryData(now)) || Boolean(c.was?.binary);
  if (binary) return { ...row, added: 0, deleted: 0, binary: true };
  const dec = new TextDecoder();
  return { ...row, ...numstat(from ? dec.decode(from) : "", now ? dec.decode(now) : ""), binary: false };
}

/** comparePath: a worktree-relative path, cleaned, not climbing out and not in .git (the store's checks). */
function comparePath(p: string): string {
  const { path, refused } = checkedPath(p);
  if (refused !== undefined) throw invalidArg(refused);
  return path;
}

/** checkSource: a ref side names one revision; any other side names none. */
export function checkSource(s: CompareSide): void {
  if (!s) return;
  if (s.kind !== DiffSourceKind.REF) {
    if (s.ref !== "") throw invalidArg(`ref ${JSON.stringify(s.ref)} given for a source that is not a ref`);
    return;
  }
  const ref = s.ref;
  const refuse = (why: string) => invalidArg(`ref ${JSON.stringify(ref)} ${why}`);
  if (ref === "") throw invalidArg("a ref source needs a ref");
  if (Buffer.byteLength(ref, "utf8") > 256) throw invalidArg(`ref is ${String(Buffer.byteLength(ref, "utf8"))} bytes, at most 256`);
  if (ref.startsWith("-")) throw refuse("cannot start with -");
  if (ref.startsWith("^")) throw refuse("cannot start with ^");
  if (ref.includes("..")) throw refuse("cannot be a range");
  if (/[:?*[\\]/.test(ref)) throw refuse("cannot hold any of : ? * [ \\");
  if (/[\s\p{Cc}]/u.test(ref)) throw refuse("cannot hold whitespace or control characters");
}

/** A ref the mock's checkouts do not have: one under gone/ (a branch deleted since the tab opened). */
const gone = (s: CompareSide): s is DiffSource => s?.kind === DiffSourceKind.REF && s.ref.startsWith("gone/");

/** A path as the page operations see it: with data it is a file, and without realPath nothing is there. */
export interface PageFile {
  path: string;
  outsideHome: boolean;
  realPath?: string;
  modifiedAt?: number;
  /** The permission bits of where its symlinks lead. */
  mode?: number;
  isDir?: boolean;
  data?: Uint8Array;
  mime?: string;
  binary?: boolean;
}

export class MockFiles {
  private disk = new SystemDisk(fixtures());

  constructor(private readonly detailOf: (path: string) => DetailFiles | undefined) {}

  /** POST /__mock/compare/files?count=N[&first=M]: this many more files in every comparison, for a long list, and M that sort above them all. */
  extraCompareFiles = 0;
  firstCompareFiles = 0;
  /** POST /__mock/compare/commits?count=N: this many more commits on every list, older than the worktree's own. */
  extraCompareCommits = 0;
  /** Characters of the newest commit's subject, past its own, to see a long message (its body grows too). */
  longCommitSubject = 0;

  /** The user's unsaved text, which the daemon holds in memory (mock/unsaved.ts): a restart ends it. */
  readonly unsaved = new MockUnsaved();

  reset(): void {
    this.unsaved.reset();
    this.committed.clear();
    this.comparisonFixtures.clear();
    this.rows.clear();
    this.mediaGrants.clear();
    this.grants.clear();
    this.extraCompareFiles = 0;
    this.firstCompareFiles = 0;
    this.extraCompareCommits = 0;
    this.longCommitSubject = 0;
    this.links.clear();
    this.removedTrees.clear();
    this.disk = new SystemDisk(fixtures());
  }

  /** Every file written since the reset in a git worktree, by its path on disk: what HEAD and the merge base hold of it. */
  private committed = new Map<string, Committed>();

  /**
   * A write changed a worktree's file as git sees it: its detail row before (the fixture's or
   * the last write's) and after (undefined: no change). server.ts lays it over the worktree's
   * detail and status.
   */
  onWorktreeChange: (worktree: string, rel: string, before: ChangedFile | undefined, after: ChangedFile | undefined) => void = () => {};

  /** The deepest registered git checkout holding abs, and the path in it. */
  private worktreeOf(abs: string): { worktree: string; rel: string } | undefined {
    let best = "";
    for (const p of this.checkouts()) if (p.length > best.length && abs.startsWith(`${p}/`) && this.detailOf(p)) best = p;
    return best ? { worktree: best, rel: abs.slice(best.length + 1) } : undefined;
  }

  /** Before a write: what git holds of the file, recorded once from what the fixtures say is there. */
  private beforeWrite(real: string): Committed | undefined {
    const known = this.committed.get(real);
    if (known) return known;
    const at = this.worktreeOf(real);
    if (!at) return undefined;
    const was = this.detailOf(at.worktree)?.files?.find((f) => f.path === at.rel);
    const e = this.onDisk(real);
    const now = e && !e.dir ? e.data : null;
    const older = now && !was?.binary ? enc.encode(olderOf(at.rel, new TextDecoder().decode(now))) : now;
    let head = now;
    let base = now;
    if (was?.uncommitted) {
      if (was.status === "?" || was.status === "A") head = base = null;
      else if (was.status === "D") head = base = enc.encode(generated(at.rel));
      else head = base = older;
    } else if (was) {
      base = was.status === "A" ? null : was.status === "D" ? enc.encode(generated(at.rel)) : older;
    }
    const c: Committed = { ...at, head, base, ...(was ? { was } : {}) };
    this.committed.set(real, c);
    return c;
  }

  /** After a write: the file's row as git derives it now, handed on when it changed. */
  private afterWrite(real: string, c: Committed | undefined): void {
    if (!c) return;
    const before = this.rows.has(real) ? this.rows.get(real) : c.was;
    const e = this.disk.get(real);
    const after = deriveRow(c, e && !e.dir ? e.data : null);
    this.rows.set(real, after);
    if (JSON.stringify(before ?? null) !== JSON.stringify(after ?? null)) this.onWorktreeChange(c.worktree, c.rel, before, after);
  }

  /** The last derived row of each written file. */
  private rows = new Map<string, ChangedFile | undefined>();

  /** The files on disk under dir (the fixtures and every file written since the reset), relative to it, as a walk of it finds them. */
  writtenUnder(dir: string): string[] {
    const root = systemReal(dir);
    if (this.removed(root)) return [];
    return [...this.disk.keys()].filter((p) => p.startsWith(`${root}/`) && this.disk.get(p)?.dir !== true).map((p) => p.slice(root.length + 1));
  }

  /** Trees removed since the reset (git worktree remove): nothing is on disk under them while no checkout is there again. */
  private removedTrees = new Set<string>();

  /** A worktree's folder was removed: every file under it goes, fixtures and writes alike. */
  removeTree(dir: string): void {
    const root = systemReal(dir);
    const under = (k: string) => k === root || k.startsWith(`${root}/`);
    for (const k of [...this.disk.keys()]) if (under(k)) this.disk.delete(k);
    for (const k of [...this.committed.keys()]) if (under(k)) this.committed.delete(k);
    for (const k of [...this.rows.keys()]) if (under(k)) this.rows.delete(k);
    this.removedTrees.add(root);
  }

  /** Whether abs went with a removeTree, a registered checkout too: a project's own folder that is gone (project.locate). */
  removedTree(abs: string): boolean {
    const real = systemReal(abs);
    for (const t of this.removedTrees) if (real === t || real.startsWith(`${t}/`)) return true;
    return false;
  }

  /** abs is in a removed tree that no registered checkout took again. */
  removed(abs: string): boolean {
    const real = systemReal(abs);
    for (const t of this.removedTrees) if ((real === t || real.startsWith(`${t}/`)) && !this.checkouts().includes(t)) return true;
    return false;
  }

  /** Where a path's link leads, for ReadFile's real_path; POST /__mock/fs/link. */
  readonly links = new Map<string, string>();

  /** A file's bytes, a link followed; undefined for a folder or nothing. */
  bytesAt(path: string): Uint8Array | undefined {
    const e = this.onDisk(this.realOf(path));
    return e && !e.dir ? e.data : undefined;
  }

  /** A file's contents as text; null when nothing is there. */
  textOf(path: string): string | null {
    const e = this.onDisk(path);
    return e ? new TextDecoder().decode(e.data) : null;
  }

  /** Whether a folder is at `abs`: one listed as such, or one holding a file. */
  hasFolder(abs: string): boolean {
    if (this.disk.get(abs)?.dir) return true;
    const real = systemReal(abs);
    for (const p of this.disk.keys()) if (p.startsWith(`${real}/`)) return true;
    return false;
  }

  /** The files on disk anywhere under the folder at `abs`, in byte order. */
  filesUnder(abs: string): string[] {
    const under = `${systemReal(abs)}/`;
    return [...this.disk].filter(([p, e]) => !e.dir && p.startsWith(under) && !this.removed(p)).map(([p]) => p).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  }

  /** A fixture supplied before completion opts this checkout into saved reviews. */
  readonly comparisonFixtures = new Set<string>();

  /** Seed both sides of a change, including real screenshots, on the mock disk. */
  seedComparison(path: string, base: Uint8Array, working: Uint8Array): void {
    const real = systemReal(path);
    const checkout = this.worktreeOf(real);
    if (!checkout) throw new Error("not a mock checkout");
    this.comparisonFixtures.add(checkout.worktree);
    const c = { ...checkout, head: base, base };
    this.committed.set(real, c);
    this.disk.set(real, { data: working, mime: path.endsWith(".png") ? "image/png" : "text/plain", binary: binaryData(working) });
    this.afterWrite(real, c);
  }

  /** Writes a file's contents; with `touch`, only its modification time moves (touch(1); `s` is ignored). */
  write(path: string, s: string, touch = false): void {
    const was = this.disk.get(path);
    const modifiedAt = Math.max(Date.now(), (was?.modifiedAt ?? 0) + 1);
    if (touch && was) {
      this.disk.set(path, { ...was, modifiedAt });
      return;
    }
    const c = this.beforeWrite(systemReal(path));
    const existed = this.kindAt(path) === "file";
    // Writing under a removed folder makes it again (mkdir -p).
    for (const t of [...this.removedTrees]) if (systemReal(path) === t || systemReal(path).startsWith(`${t}/`)) this.removedTrees.delete(t);
    const entry = text(s, was?.mime ?? "text/plain; charset=utf-8");
    // A NUL makes it binary, as the daemon reads it (fsx.ReadSlice).
    this.disk.set(path, { ...entry, ...(binaryData(entry.data) && { binary: true }), modifiedAt });
    this.touched(systemReal(path), existed);
    this.afterWrite(systemReal(path), c);
  }

  /** A file of a worktree was written on disk: its fs event (onFileTouched), whether it was there before. */
  private touched(real: string, existed: boolean): void {
    const at = this.worktreeOf(real);
    if (at) this.onFileTouched(at.worktree, at.rel, existed);
  }

  /** The app itself wrote a file (the project store's FileWritten): the worktree it is in, or "". */
  onFileWritten: (worktree: string) => void = () => {};

  /** An fs event on a worktree's file (the project store's tree window, WorktreeFilesChanged). */
  onFileTouched: (worktree: string, rel: string, existed: boolean) => void = () => {};

  /**
   * `git add -A && git commit` in a worktree, made outside the app: every uncommitted change
   * (the detail's and every file written since the reset) becomes HEAD's, so the rows go
   * from the working tree's to the branch's (none without a base). False: nothing to commit.
   */
  commit(worktree: string): boolean {
    const hasBase = (this.detailOf(worktree)?.baseRef ?? "") !== "";
    const root = systemReal(worktree);
    const paths = new Set<string>();
    for (const f of this.detailOf(worktree)?.files ?? []) if (f.uncommitted) paths.add(`${root}/${f.path}`);
    for (const [real, c] of this.committed) if (c.worktree === worktree && !sameData(c.head, this.dataAt(real))) paths.add(real);
    for (const real of [...paths]) if (this.committed.has(real) && sameData(this.committed.get(real)?.head ?? null, this.dataAt(real))) paths.delete(real);
    if (paths.size === 0) return false;
    for (const real of paths) {
      const c = this.beforeWrite(real);
      if (!c) continue;
      c.head = this.dataAt(real);
      if (!hasBase) c.base = c.head;
      this.afterWrite(real, c);
    }
    return true;
  }

  /** A file's bytes on disk now; null when there is none. */
  private dataAt(real: string): Uint8Array | null {
    const e = this.onDisk(real);
    return e && !e.dir ? e.data : null;
  }

  /** The worktree that has `abs` among its changed files, and that file. */
  private changed(abs: string): { worktree: string; file: ChangedFile } | undefined {
    for (const wt of [CF, `${CF}.worktrees/feat-sidebar`, `${CF}.worktrees/fix-resize`, `${HOME}/src/ghostty-playground`]) {
      if (!abs.startsWith(`${wt}/`)) continue;
      const rel = abs.slice(wt.length + 1);
      const file = this.detailOf(wt)?.files?.find((f) => f.path === rel);
      if (file) return { worktree: wt, file };
    }
    return undefined;
  }

  /** What a checkout's search listing (mock/textSearch.ts listedAt) has at abs: its text, a folder, or nothing. */
  listedAt: (abs: string) => { text: string } | "dir" | null = () => null;

  /** The file on disk now, fixtures first, then a changed file's generated contents, then a file the search listing names. */
  private onDisk(abs: string): Entry | undefined {
    const e = this.disk.get(abs);
    if (e) return e;
    if (this.removed(abs)) return undefined;
    const c = this.changed(abs);
    if (!c) {
      const listed = this.listedAt(systemReal(abs));
      return listed && listed !== "dir" ? text(listed.text) : undefined;
    }
    if (c.file.status === "D") return undefined;
    if (c.file.binary) return { data: PNG, mime: "image/png", binary: true };
    return text(generated(c.file.path));
  }

  /** Grants (preview.Grants): an id per tree or file, the daemon's 32 hex digits, the same for the same scope across restarts. */
  private grants = new Map<string, Grant>();

  /** The pages listener's port (mock/pagesListener.ts): PreviewFile's URLs are on it. */
  pagesPort = 0;
  /** Every registered project's and worktree's path (server.ts): a preview's scope is the deepest holding the file. */
  checkouts: () => readonly string[] = () => [];
  /** The name of the project without git whose checkout path is (for its refusal), else undefined. */
  notGit: (projectId: string, path: string) => string | undefined = () => undefined;
  /** Whether a folder the mock's tree knows is at abs (mock/filesystem.ts), beside the fixtures' own. */
  folderAt: (abs: string) => boolean = () => false;

  /** Where the path leads: a link's target (POST /__mock/fs/link), else itself. */
  realOf(abs: string): string {
    return this.links.get(abs) ?? this.links.get(systemReal(abs)) ?? systemReal(abs);
  }

  /** What is at abs, a link followed: a file, a folder, or nothing. */
  kindAt(abs: string): "file" | "dir" | undefined {
    const real = this.realOf(abs);
    const e = this.onDisk(real);
    if (e && !e.dir) return "file";
    return this.isFolder(real) ? "dir" : undefined;
  }

  /** A folder is at abs: a fixture folder, one holding a fixture, a folder of the mock's tree or a registered checkout. */
  isFolder(abs: string): boolean {
    if (this.removed(abs)) return false;
    return this.hasFolder(abs) || this.folderAt(abs) || this.checkouts().includes(abs) || this.holdsChanged(abs) || this.listedAt(systemReal(abs)) === "dir";
  }

  /** What a checkout's search listing and ignored files put directly in the folder at abs (server.ts). */
  listedChildren: (abs: string) => readonly string[] = () => [];
  /** The names in the mock's tree's folder at abs (mock/filesystem.ts). */
  treeChildren: (abs: string) => readonly string[] = () => [];

  /** The names directly in the folder at abs, as a readdir finds them: on disk, in the tree, a checkout's .git, changed files, the search listing. */
  private childNames(abs: string): Set<string> {
    const real = systemReal(abs);
    const names = new Set<string>(this.treeChildren(real));
    const first = (p: string) => p.slice(real.length + 1).split("/")[0] ?? "";
    for (const k of this.disk.keys()) if (k.startsWith(`${real}/`)) names.add(first(k));
    for (const c of this.checkouts()) if (c.startsWith(`${real}/`)) names.add(first(c));
    if (this.detailOf(real)) names.add(".git");
    const at = this.worktreeOf(real) ?? (this.detailOf(real) ? { worktree: real, rel: "" } : undefined);
    for (const f of (at && this.detailOf(at.worktree)?.files) || []) {
      const rel = at?.rel ? (f.path.startsWith(`${at.rel}/`) ? f.path.slice(at.rel.length + 1) : "") : f.path;
      if (rel && f.status !== "D") names.add(rel.split("/")[0] ?? "");
    }
    for (const n of this.listedChildren(real)) names.add(n);
    names.delete("");
    return names;
  }

  /** A folder's size as APFS reports it: 64 bytes, and 32 for each entry in it. */
  private folderSize(abs: string): number {
    return 64 + 32 * this.childNames(abs).size;
  }

  /** A folder of a worktree holding one of its changed files (onDisk reads those). */
  private holdsChanged(abs: string): boolean {
    const at = this.worktreeOf(abs);
    return Boolean(at && this.detailOf(at.worktree)?.files?.some((f) => f.status !== "D" && f.path.startsWith(`${at.rel}/`)));
  }

  private mint(dir: string, file = ""): string {
    // preview's derive: what the grant serves, hashed, so the same tree gets the same id (and origin).
    const id = createHash("sha256").update(`code-foundry page grant v1\0${file ? "file" : "dir"}\0${dir}\0${file}`).digest("hex").slice(0, 32);
    this.grants.set(id, { dir, file });
    return id;
  }

  /** Filesystem.previewScope: the deepest registered checkout holding the file, else its folder, as long as the floor allows the tree; else the file alone. */
  private previewScope(file: string): { scope: string; single: boolean } {
    let best = "";
    for (const p of this.checkouts()) if (p.length > best.length && within(p, file) && p !== file && scopeOK(p)) best = p;
    if (best) return { scope: best, single: false };
    const dir = file.slice(0, file.lastIndexOf("/")) || "/";
    return scopeOK(dir) ? { scope: dir, single: false } : { scope: file, single: true };
  }

  /** FilesystemService.PreviewFile: a grant for the file's scope and its URL on the pages listener. */
  previewFile(baseDir: string, path: string, grantHost: boolean): Omit<PreviewInit, "page"> & { resolvedPath: string } {
    const r = this.readFile(baseDir, path, 1n);
    const abs = r.resolvedPath ?? "";
    if (r.notFound) throw new ConnectError(`${abs} does not exist`, Code.NotFound);
    if (r.isDir) throw new ConnectError(`${abs} is a directory`, Code.InvalidArgument);
    const real = r.realPath ?? abs;
    if (guarded(abs) || guarded(real)) throw new ConnectError(`${abs} is in a protected folder (Code Foundry's own data, credentials or ~/Library), so it cannot be previewed`, Code.InvalidArgument);
    if (r.outsideHome && !inTemp(abs)) throw new ConnectError(`${abs} links into a temp folder, so it cannot be previewed from here: open ${real}`, Code.InvalidArgument);
    const { scope, single } = this.previewScope(abs);
    const grant = single ? this.mint(abs.slice(0, abs.lastIndexOf("/")), abs) : this.mint(scope);
    const rel = single ? abs.slice(abs.lastIndexOf("/") + 1) : abs.slice(scope.length + 1);
    const port = String(this.pagesPort);
    const url = grantHost ? `http://${grant}.localhost:${port}/${escapePath(rel)}` : `http://127.0.0.1:${port}/preview/${grant}/${escapePath(rel)}`;
    return { url, scope, singleFile: single, resolvedPath: abs };
  }

  /**
   * What the preview route serves for `rel` under `grant` (preview.open): the file, a
   * folder (the route redirects to its slash, then serves its index.html), or undefined for
   * 404: an unknown grant, a path above its tree, outside its one file, guarded, or missing.
   */
  previewEntry(grant: string, rel: string): { kind: "file"; data: Uint8Array; mime: string; modifiedAt: number; abs: string } | { kind: "dir" } | undefined {
    const g = this.grants.get(grant);
    if (!g) return undefined;
    let decoded: string;
    try {
      decoded = decodeURIComponent(rel);
    } catch {
      return undefined;
    }
    const abs = cleanAbs(`${g.dir}/${cleanAbs(`/${decoded}`)}`);
    if (g.file && abs !== g.file) return undefined;
    if (!within(g.dir, abs) || guarded(abs) || guarded(this.realOf(abs))) return undefined;
    // A temp grant reads only its own tree, a home grant nothing in a temp folder.
    if (inTemp(g.dir) !== inTemp(this.realOf(abs))) return undefined;
    const e = this.onDisk(this.realOf(abs));
    if (e && !e.dir) return { kind: "file", data: e.data, mime: detectMime(abs, e.mime), modifiedAt: e.modifiedAt ?? FIXTURE_MTIME, abs };
    if (!this.isFolder(this.realOf(abs))) return undefined;
    return { kind: "dir" };
  }

  /** The index.html of a folder a grant serves, as previewEntry answers for it. */
  previewIndex(grant: string, rel: string) {
    return this.previewEntry(grant, `${rel.replace(/\/+$/, "")}/index.html`.replace(/^\//, ""));
  }

  /** POST /__mock/fs/log: a generated log of `bytes` at `path` (mock/media.ts mockLog). */
  writeLog(path: string | null, bytes: number): void {
    this.disk.set(path ?? `${CF}/logs/big.log`, { ...text(mockLog(bytes)), modifiedAt: Date.now() });
  }

  /** StreamFile's grants (preview.GrantMedia): a random id per path, new each run. */
  private mediaGrants = new Map<string, string>();

  /** FilesystemService.StreamFile (fsx.OpenMedia): a URL streaming a video or audio file, on the API listener. */
  streamFile(baseDir: string, path: string): StreamInit {
    const p = resolveReadPath(baseDir, path);
    const mime = mediaType(p);
    if (!mime) throw invalidArg(`${path} is not a video or audio file`);
    const r = this.readFile(baseDir, path, 1n);
    if (r.notFound) throw new ConnectError(`${path} does not exist`, Code.NotFound);
    if (r.isDir) throw invalidArg(`${path} is a directory`);
    const real = r.realPath ?? p;
    if (!mediaType(real)) throw invalidArg(`${path} leads to ${real}, which is not a video or audio file`);
    let grant = [...this.mediaGrants].find(([, a]) => a === p)?.[0];
    if (!grant) {
      grant = randomBytes(16).toString("hex");
      this.mediaGrants.set(grant, p);
    }
    return { url: `/media/${grant}/${escapeSegment(p.slice(p.lastIndexOf("/") + 1))}`, mimeType: mime, size: r.size, modifiedAt: r.modifiedAt };
  }

  /** GET /media/<grant>/<name>: the media file the grant streams, checked again (fsx.OpenMedia), or undefined (404). */
  mediaEntry(pathname: string): { data: Uint8Array; mime: string; modifiedAt: number } | undefined {
    const m = /^\/media\/([^/]+)\/(.*)$/.exec(pathname);
    if (!m) return undefined;
    const abs = this.mediaGrants.get(m[1] ?? "");
    if (abs === undefined) return undefined;
    let name: string;
    try {
      name = decodeURIComponent(m[2] ?? "");
    } catch {
      return undefined;
    }
    if (name !== abs.slice(abs.lastIndexOf("/") + 1)) return undefined;
    const mime = mediaType(abs);
    const e = this.onDisk(abs);
    if (!mime || !e || e.dir || !readable(this.realOf(abs)) || !mediaType(this.realOf(abs))) return undefined;
    return { data: e.data, mime, modifiedAt: e.modifiedAt ?? FIXTURE_MTIME };
  }

  /** FilesystemService.ReadFile (fsx.ReadFile). */
  readFile(baseDir: string, path: string, maxBytes: bigint): ReadInit {
    if (maxBytes < 0n) throw invalidArg(`max_bytes ${String(maxBytes)} is negative`);
    const abs = resolveReadPath(baseDir, path);
    // EvalSymlinks: a parent that is a file is no "not found" but a failed read.
    for (let d = parentOf(abs); d !== "/"; d = parentOf(d)) {
      const up = this.disk.get(this.realOf(d));
      if (up && !up.dir) throw new ConnectError(`fsx: read ${abs}: not a directory`, Code.Internal);
    }
    const real = this.realOf(abs);
    const e = this.onDisk(real) ?? (this.isFolder(real) ? { data: new Uint8Array(), mime: "", dir: true } : undefined);
    if (!e) {
      if (!readable(abs)) throw invalidArg(`${path} is outside your home directory and the temp folders`);
      const outsideHome = !within(HOME, abs) || (inTemp(abs) && !within(HOME, abs));
      // The path its folder leads to, when the folder is there.
      const dir = parentOf(abs);
      const realDir = this.realOf(dir);
      const there = dir === "/" || this.isFolder(realDir);
      return { resolvedPath: abs, notFound: true, outsideHome, ...(there ? { realPath: `${realDir === "/" ? "" : realDir}/${abs.slice(abs.lastIndexOf("/") + 1)}` } : {}) };
    }
    if (!readable(real)) throw invalidArg(`${path} is outside your home directory and the temp folders`);
    const outsideHome = !within(HOME, real) || (inTemp(abs) && !within(HOME, abs));
    const base = { resolvedPath: abs, realPath: real, outsideHome, mode: e.mode ?? (e.dir ? 0o755 : 0o644) };
    const modifiedAt = BigInt(e.modifiedAt ?? FIXTURE_MTIME);
    if (e.dir) return { ...base, isDir: true, size: BigInt(e.size ?? this.folderSize(real)), modifiedAt };
    const size = e.size ?? e.data.length;
    const media = mediaType(abs);
    const etag = etagOf(e.data, e.modifiedAt ?? FIXTURE_MTIME);
    if (media) return { ...base, size: BigInt(size), binary: true, media: true, mimeType: media, modifiedAt, etag };
    // DetectMIME: by the name, else what the bytes look like (the fixture says).
    const mime = detectMime(abs, e.mime);
    const binary = Boolean(e.binary) || e.data.subarray(0, 8000).includes(0) || !textMime(mime);
    // Zero is 1 MiB; text never more than 1 MiB, anything else up to 32 MiB.
    const asked = maxBytes === 0n ? TEXT_MAX : maxBytes > BigInt(READ_MAX) ? READ_MAX : Number(maxBytes);
    const limit = Math.min(asked, binary ? READ_MAX : TEXT_MAX);
    return { ...base, contents: e.data.slice(0, limit), size: BigInt(size), truncated: size > Math.min(limit, e.data.length), binary, mimeType: mime, modifiedAt, etag };
  }

  /** What a page's file operations find at an absolute path (fsx.Reader.look): the whole file, a folder or nothing. */
  pageFile(abs: string, grant?: MockGrant): PageFile {
    // Reader.Granting: what pages may not read and the grant covers is read.
    const check = (p: string, asked = p) => { if (!grant?.covers(p)) checkPageRead(p, asked); };
    check(abs);
    let r: ReadInit;
    try {
      r = this.readFile("", abs, 1n);
    } catch (err) {
      // Below what is a file now: missing like any other.
      if (err instanceof ConnectError && err.code === Code.Internal && readable(abs)) return { path: abs, outsideHome: !within(HOME, abs) };
      throw err;
    }
    const base = { path: abs, outsideHome: r.outsideHome ?? false };
    if (r.notFound) return base;
    const real = r.realPath ?? abs;
    check(real, abs);
    const at = { ...base, realPath: real, modifiedAt: Number(r.modifiedAt), mode: r.mode };
    const e = this.onDisk(real);
    return !e || e.dir ? { ...at, isDir: true } : { ...at, data: e.data, mime: r.mimeType ?? "", binary: r.binary ?? false };
  }

  /**
   * fsx.Writer.Lookup's and Write's checks of where a write lands: in reach (home), clear of
   * the config home and of any repository's .git, not a folder, its folder there; `within` keeps it in a tree
   * (page.export's folder). `anywhere` (file.write) refuses only Code Foundry's own data. The path as
   * asked names it in every refusal.
   */
  private locate(baseDir: string, path: string, within_ = "", anywhere = false): { abs: string; entry: Entry | undefined; noDir: boolean } {
    if (path.includes("\0") || baseDir.includes("\0")) throw invalidArg("the path holds a NUL");
    const abs = resolveReadPath(baseDir, path);
    const real = this.realOf(abs);
    const dir = real.slice(0, real.lastIndexOf("/")) || "/";
    let noDir = !this.isFolder(dir);
    // A parent that is a file: not a directory.
    for (let d = dir; d !== "/" && noDir; d = d.slice(0, d.lastIndexOf("/")) || "/") {
      const e = this.disk.get(d);
      if (e && !e.dir) throw invalidArg(`a parent of ${path} is not a directory`);
      if (this.isFolder(d)) break;
    }
    if (anywhere) {
      if (keptFromThreads(real)) throw invalidArg(`${path} is Code Foundry's own data, which nothing writes but the app`);
    } else if (!within(HOME, real)) throw invalidArg(`${path} is outside your home directory`);
    else if (inConfigHome(real)) throw invalidArg(`${path} is Code Foundry's own data, which cannot be edited`);
    else if (inGitDir(abs) || inGitDir(real)) throw invalidArg(`${path} is Git's own data (.git), which cannot be edited`);
    if (within_ && !noDir && (!within(within_, real) || real === within_)) throw invalidArg(`${path} leads outside ${within_}`);
    const entry = noDir ? undefined : (this.onDisk(real) ?? (this.isFolder(real) ? { data: new Uint8Array(), mime: "", dir: true } : undefined));
    noDir = noDir && !entry;
    return { abs, entry, noDir };
  }

  /** fsx.Writer.Lookup: what a write would find there, writing nothing. */
  lookupWrite(baseDir: string, path: string, within_ = ""): { path: string; notFound: boolean; size: number; modifiedAt: number } {
    const t = this.locate(baseDir, path, within_);
    if (t.noDir) throw invalidArg(`the directory of ${path} does not exist`);
    if (!t.entry) return { path: t.abs, notFound: true, size: 0, modifiedAt: 0 };
    if (t.entry.dir) throw invalidArg(`${path} is a directory`);
    return { path: t.abs, notFound: false, size: t.entry.size ?? t.entry.data.length, modifiedAt: t.entry.modifiedAt ?? FIXTURE_MTIME };
  }

  /**
   * fsx.Writer.Editable (Filesystem.CheckEdit, file.open --edit's check): the path the
   * File tab could edit and save, or make, or why not. The mock's files are all writable.
   */
  editable(baseDir: string, path: string): string {
    if (path.includes("\0") || baseDir.includes("\0")) throw invalidArg("the path holds a NUL");
    const p = resolveReadPath(baseDir, path);
    const t = this.locate(baseDir, path);
    if (t.noDir) throw invalidArg(`the directory of ${p} does not exist`);
    if (!t.entry) return p;
    if (t.entry.dir) throw invalidArg(`${p} is a directory, not a file`);
    const f = this.readFile(baseDir, path, 0n);
    const contents = f.contents ?? new Uint8Array();
    let why = "";
    if ((f.mimeType ?? "").startsWith("image/")) why = "is an image, which the File tab shows but does not edit";
    else if (f.media) why = "is a video or audio file, which the File tab plays but does not edit";
    else if (f.binary) why = "is a binary file, which the File tab does not edit";
    else if (f.truncated) why = "is over 1 MiB, the most the File tab edits";
    else if (contents[0] === 0xef && contents[1] === 0xbb && contents[2] === 0xbf) why = "starts with a byte order mark, which saving would drop";
    else {
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(contents);
      } catch {
        why = "is not valid UTF-8, which saving would damage";
      }
    }
    if (why) throw invalidArg(`${p} ${why}`);
    return p;
  }

  /**
   * fsx.Writer.Write: a changed or vanished file is a conflict, nothing written; force writes
   * whatever is there; create takes a place where nothing is; an etag replaces the file that has
   * it (file.write, with `anywhere`). Its refusals in its order.
   */
  writeFile(req: WriteRequest, within_ = ""): WriteInit & { etag?: string } {
    if (req.contents.length > TEXT_MAX) throw invalidArg(`contents are ${String(req.contents.length)} bytes, at most ${String(TEXT_MAX)}`);
    if (req.force && req.create) throw invalidArg("set force or create, not both");
    if (req.etag && (req.force || req.create)) throw invalidArg("an etag is the file a write replaces, so not with force or create");
    const t = this.locate(req.baseDir, req.path, within_, req.anywhere);
    const e = t.entry;
    if (e?.dir) throw invalidArg(`${req.path} is a directory`);
    const stamp = (x: Entry) => ({ modifiedAt: BigInt(x.modifiedAt ?? FIXTURE_MTIME), size: BigInt(x.size ?? x.data.length), etag: etagOf(x.data, x.modifiedAt ?? FIXTURE_MTIME) });
    if (req.create && e) return { resolvedPath: t.abs, ...stamp(e), conflict: true };
    if (!req.create && !req.force) {
      if (!e) return { resolvedPath: t.abs, conflict: true, notFound: true };
      const s = stamp(e);
      if (req.etag ? s.etag !== req.etag : s.modifiedAt !== req.modifiedAt || s.size !== req.size) return { resolvedPath: t.abs, ...s, conflict: true };
    }
    if (t.noDir) throw invalidArg(`the directory of ${req.path} does not exist`);
    const real = this.realOf(t.abs);
    const was = this.disk.get(real);
    const committed = this.beforeWrite(real);
    const existed = this.kindAt(real) === "file";
    const data = Uint8Array.from(req.contents);
    // What is written is binary by its own bytes, as the daemon reads it again, not by what it replaced.
    this.disk.set(real, { data, mime: was?.mime ?? e?.mime ?? "text/plain; charset=utf-8", ...(binaryData(data) && { binary: true }), modifiedAt: Math.max(Date.now(), (e?.modifiedAt ?? 0) + 1) });
    this.touched(systemReal(real), existed);
    this.afterWrite(real, committed);
    this.onFileWritten(this.worktreeOf(systemReal(real))?.worktree ?? "");
    const now = this.disk.get(real);
    return { resolvedPath: t.abs, modifiedAt: BigInt(now?.modifiedAt ?? 0), size: BigInt(now?.data.length ?? 0), etag: now ? etagOf(now.data, now.modifiedAt ?? 0) : "" };
  }

  /**
   * The worktree a comparison names, as the daemon's RPCs and store check it: both fields
   * required, the worktree one of the project's (store refusals keep their "not found: " prefix).
   */
  private compareDetail(projectId: string, worktree: string): DetailFiles {
    if (projectId === "" || worktree === "") throw new ConnectError("project_id and path are required", Code.InvalidArgument);
    // gitWorktree: the path as filepath.Clean leaves it, relative ones too.
    const clean = cleanPath(worktree);
    // A project without git has its one checkout, which has nothing to compare (gitWorktree's requireGit).
    const notGit = this.notGit(projectId, clean);
    if (notGit) throw new ConnectError(`failed precondition: ${notGit} is not a git repository`, Code.FailedPrecondition);
    const detail = clean.startsWith("/") ? this.detailOf(clean) : undefined;
    if (!detail || detail.projectId !== projectId) throw new ConnectError(`not found: no worktree ${goQuote(clean)} in project ${projectId}`, Code.NotFound);
    return detail;
  }

  /** What a comparison lists: the detail's files, cut down to what the two sources can differ in, and to `paths` (matchesPath). */
  compare(projectId: string, worktree: string, base: CompareSide, head: CompareSide, paths: readonly string[] = []): CompareInit {
    if (projectId === "" || worktree === "") throw new ConnectError("project_id and path are required", Code.InvalidArgument);
    // The store's checks of the paths come before the worktree's (compare.go CompareWorktree, comparePath).
    if (paths.length > 1000) throw invalidArg(`${String(paths.length)} paths, at most 1000`);
    const asked = paths.map(comparePath);
    checkSource(base);
    checkSource(head);
    const detail = this.compareDetail(projectId, worktree);
    const baseRef = detail.baseRef ?? "";
    // An unset side is the daemon's default for it: the merge base, and the working tree for the head.
    const resolved = (s: CompareSide, def: DiffSourceKind) => {
      const kind = s === undefined || s.kind === DiffSourceKind.UNSPECIFIED ? def : s.kind;
      if (kind === DiffSourceKind.REF) return { kind, label: s?.ref ?? "", ...(gone(s) ? {} : { sha: "ddc0461310bb" }) };
      if (kind === DiffSourceKind.STAGED) return { kind, label: "Staged" };
      if (kind === DiffSourceKind.WORKING_TREE) return { kind, label: "Working tree" };
      return { kind: DiffSourceKind.MERGE_BASE, label: baseRef || "HEAD", sha: "c6d3bc2477aa" };
    };
    const meta = { base: resolved(base, DiffSourceKind.MERGE_BASE), head: resolved(head, DiffSourceKind.WORKING_TREE), baseRef, mergeBase: baseRef ? "c6d3bc2477aa" : "" };
    const missing = [base, head].find(gone);
    if (missing) return { ...meta, error: `${missing.ref} does not name a commit in this checkout` };
    // A commit from the Commits list (a full sha) shows every changed file, for something to look at.
    const committedOnly = head?.kind === DiffSourceKind.REF && !isCommit(head);
    const uncommittedOnly = base?.kind === DiffSourceKind.STAGED;
    const generated = (n: number, name: (i: number) => string) => Array.from({ length: n }, (_, i) => ({ path: name(i), oldPath: "", status: "A", added: 1, deleted: 0, binary: false }));
    let files = generated(this.firstCompareFiles, (i) => `.first/file-${String(i).padStart(4, "0")}.ts`)
      .concat((detail.files ?? [])
      .filter((f) => (committedOnly ? !f.uncommitted : uncommittedOnly ? f.uncommitted : true))
      .map((f) => ({ path: f.path, oldPath: f.oldPath ?? "", status: f.status, added: f.added ?? 0, deleted: f.deleted ?? 0, binary: f.binary ?? false, ...(f.baseMode && { baseMode: f.baseMode, headMode: f.headMode }) })))
      .concat(generated(this.extraCompareFiles, (i) => `generated/file-${String(i).padStart(4, "0")}.ts`));
    const unmatchedPaths: string[] = [];
    if (asked.length > 0) {
      const matches = (file: string, p: string) => p === "." || file === p || file.startsWith(`${p}/`);
      const matched = new Set<string>();
      files = files.filter((f) => {
        let keep = false;
        for (const p of asked) {
          if (matches(f.path, p) || (f.oldPath !== "" && matches(f.oldPath, p))) {
            matched.add(p);
            keep = true;
          }
        }
        return keep;
      });
      for (const p of asked) if (!matched.has(p)) unmatchedPaths.push(p);
    }
    return { ...meta, files, totalFiles: files.length, totalAdded: files.reduce((n, f) => n + f.added, 0), totalDeleted: files.reduce((n, f) => n + f.deleted, 0), unmatchedPaths };
  }

  /** The commits of a comparison, newest first, each the next one's child; the last is a root. None when the base side is no commit before the head. */
  compareCommits(projectId: string, worktree: string, base: CompareSide, head: CompareSide): CompareLog {
    if (projectId === "" || worktree === "") throw new ConnectError("project_id and path are required", Code.InvalidArgument);
    checkSource(base);
    checkSource(head);
    const detail = this.compareDetail(projectId, worktree);
    const missing = [base, head].find(gone);
    if (missing) return { commits: [], error: `${missing.ref} does not name a commit in this checkout` };
    // The working tree and the index are HEAD's: nothing is committed between them and the head.
    if (base?.kind === DiffSourceKind.WORKING_TREE || base?.kind === DiffSourceKind.STAGED) return { commits: [] };
    void detail;
    const log = this.compareLog();
    return { commits: log.map((e, i) => ({ sha: e.sha, shortSha: e.shortSha, subject: i === 0 ? `${e.subject}${" long".repeat(this.longCommitSubject / 5)}` : e.subject, authoredAt: e.authoredAt, parent: log[i + 1]?.sha ?? "" })) };
  }

  /** The commits the mock has, newest first (the count compare/commits sets). */
  private compareLog() {
    return Array.from({ length: this.extraCompareCommits }, (_, i) => ({ sha: `e${String(i).padStart(39, "0")}`, shortSha: `e${String(i).padStart(6, "0")}`, subject: `Older commit ${String(i).padStart(4, "0")}`, authoredAt: new Date(Date.now() - (i + 1) * 3_600_000) }));
  }

  /** The message under a commit's subject: the newest commit has one. */
  compareCommitBody(projectId: string, worktree: string, sha: string): { body: string; error: string } {
    if (projectId === "" || worktree === "") throw new ConnectError("project_id and path are required", Code.InvalidArgument);
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw invalidArg(`${JSON.stringify(sha)} is not a full sha`);
    this.compareDetail(projectId, worktree);
    const log = this.compareLog();
    // Only a commit of this checkout has a message.
    if (!log.some((c) => c.sha === sha)) return { body: "", error: "this commit is not in this checkout" };
    const body = "Why it changed, in a few words.\n\nA second paragraph.";
    return { body: log[0]?.sha === sha ? (this.longCommitSubject ? `${body}\n`.repeat(20) : body) : "", error: "" };
  }

  /** The renamed file that was at path before, if the checkout has one. */
  detailRenamedFrom(worktree: string, path: string): ChangedFile | undefined {
    return this.detailOf(cleanPath(worktree))?.files?.find((f) => f.oldPath === path);
  }

  /** One file of a comparison: fileDiff's two sides, a ref on the head side being the branch. */
  compareFile(projectId: string, worktree: string, base: CompareSide, head: CompareSide, file: string, oldPath: string): CompareFileInit {
    if (projectId === "" || worktree === "") throw new ConnectError("project_id and path are required", Code.InvalidArgument);
    comparePath(file);
    if (oldPath !== "") comparePath(oldPath);
    checkSource(base);
    checkSource(head);
    this.compareDetail(projectId, worktree);
    const missing = [base, head].find(gone);
    if (missing) return { error: `${missing.ref} does not name a commit in this checkout` };
    return this.fileDiff(projectId, worktree, file, oldPath, head?.kind === DiffSourceKind.REF && !isCommit(head));
  }

  /** A file's two sides against the merge base: the branch's (branch) or the working tree's. */
  fileDiff(projectId: string, worktree: string, file: string, oldPath: string, branch: boolean): CompareFileInit {
    if (!file || file.startsWith("/") || file.split("/").includes("..")) throw invalidArg(`file ${JSON.stringify(file)} must be a path inside the worktree`);
    const detail = this.compareDetail(projectId, worktree);
    if (branch && !detail.baseRef) return { error: "the worktree has no base branch to compare with" };
    const change = detail.files?.find((f) => f.path === file);
    const disk = this.onDisk(`${worktree}/${file}`);
    const nowText = disk && !disk.binary ? new TextDecoder().decode(disk.data) : "";
    const side = (present: boolean, contents: string, binary = false) => ({ present, contents: binary ? PNG : enc.encode(contents), binary });
    const absent = { present: false };
    const written = this.committed.get(systemReal(`${cleanAbs(worktree)}/${file}`));
    if (written) {
      // A file written since the reset: its sides are what git holds of it and what is on disk.
      const now = disk && !disk.dir ? disk.data : null;
      const sideOf = (d: Uint8Array | null) => (d ? { present: true, contents: d, binary: binaryData(d) || Boolean(disk?.binary && d === now) } : absent);
      const [from, to] = branch ? [written.base, written.head] : [written.base, now];
      if (sameData(from, to)) return { old: sideOf(to), new: sideOf(to), status: "" };
      return { old: sideOf(from), new: sideOf(to), status: from === null ? "A" : to === null ? "D" : "M" };
    }
    if (!change) {
      // Unchanged (or unknown): both sides the file as it is.
      return disk ? { old: side(true, nowText, disk.binary), new: side(true, nowText, disk.binary), status: "" } : { old: absent, new: absent, status: "" };
    }
    // Only in the working tree: the branch has nothing of it (untracked) or the base's version (modified).
    if (branch && change.uncommitted) {
      if (change.status === "?" || change.status === "A") return { old: absent, new: absent, status: "" };
      const base = olderOf(file, nowText);
      return { old: side(true, base), new: side(true, base), status: "" };
    }
    const binary = change.binary ?? false;
    switch (change.status) {
      case "A":
      case "?":
        return { old: absent, new: side(true, nowText, binary), status: "A" };
      case "D": {
        const gone = generated(file);
        return { old: side(true, gone, binary), new: absent, status: "D" };
      }
      case "R":
        return { old: side(true, olderOf(oldPath || file, nowText)), new: side(true, nowText), status: oldPath && oldPath !== file ? "R" : "M" };
      default:
        return { old: side(true, olderOf(file, nowText), binary), new: side(true, nowText, binary), status: "M" };
    }
  }
}
