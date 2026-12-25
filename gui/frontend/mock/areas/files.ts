/**
 * Files, previews, media, pages and the page bridge: FilesystemService, PageService,
 * ProjectService's compare RPCs, and the file and page verbs, as the daemon serves them
 * (internal/api filesystem*.go, page*.go, project_compare.go; internal/command
 * commands_file_export.go, commands_page*.go, commands_view_file_*.go,
 * commands_view_projects.go).
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). The disk is mock/files.ts (world.files), the page store
 * mock/pages.ts (world.pages).
 */
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { CallOrigin, type UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import type { FilesystemService } from "../../src/gen/codefoundry/v1/filesystem_pb";
import { PageAccessSchema, PageOwnerSource, type PageAccess, type PageService } from "../../src/gen/codefoundry/v1/page_pb";
import type { ProjectService } from "../../src/gen/codefoundry/v1/project_pb";
import { artifactActionHandlers } from "../artifactActions";
import { artifactResource, holdArtifact } from "../artifactResources";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import { resolveCheckout, resolveSources, sourceEntries } from "../filesystem";
import { guarded as previewGuarded } from "../fsRules";
import type { MockFiles } from "../files";
import { suggestIncludeIgnored } from "../includeIgnored";
import { blankArg, byteSize, byUser, callSignal, confirmedIn, givenArg, goQuote, callerUnnamed } from "../invoke";
import { probe } from "../pageFiles";
import { formatPageCheck, pageCheckFailed, type CheckedPage } from "../pageChecks";
import type { World } from "../world";
import type { AreaCommands, AreaService } from "./area";
import { editorTable, gitOpResult, openEditorOp, revealOp } from "./projectGitOps";
import { findWorkspace } from "./projectWorkspaces";

/** The mock's disk (mock/files.ts), which mock/server.ts hands the world. */
function disk(world: World): MockFiles {
  if (!world.files) throw new ConnectError("no file exports here", Code.Unimplemented);
  return world.files;
}

/** EmitTo(ShowView name).CLIResult (mock/emit.ts). */
const showView = (world: World, ctx: UiContext | undefined, name: string, params?: Record<string, string>) =>
  world.emitTo({ intent: { case: "showView", value: { name, ...(params && { params }) } } }).cliResult(ctx);
/** internal/command canFindInTerminal: a terminal with the keyboard; the CLI always. */
const canFindInTerminal = (c: UiContext | undefined) => !c?.activeView || Boolean(c.activeTerminalId);

/** canFindFiles: a thread view with a project or workspace; the CLI always. */
const canFindFiles = (c: UiContext | undefined) => !c?.activeView || (c.activeView === "thread" && Boolean(c.activeThreadId) && Boolean(c.activeProjectId || c.activeWorkspaceId));
const whyNoFind = (c: UiContext | undefined) => (c?.activeView === "thread" && c.activeThreadId ? "the thread has no project" : "no thread is on screen");
/** canSearchFile: a thread view; the CLI always. */
const canSearchFile = (c: UiContext | undefined) => !c?.activeView || (c.activeView === "thread" && Boolean(c.activeThreadId));

// ---- Pages (commands_page.go) ----

type How = "shown" | "written" | "pages-directory";
const HOW: Record<number, How> = { [PageOwnerSource.SHOWN]: "shown", [PageOwnerSource.WRITTEN]: "written", [PageOwnerSource.PAGES_DIRECTORY]: "pages-directory" };
const ownerWhy = (how: How | undefined) => (how === "written" ? "it wrote the page" : how === "pages-directory" ? "its pages directory" : "it showed the page");
type Access = Pick<PageAccess, "path" | "artifactId" | "documentId" | "artifactSdk" | "directPreview" | "updateDismissed" | "trusted" | "trustedByUser" | "trustRevision" | "trustHistory" | "ownerThread"> & { owners: { threadId: string; source: PageOwnerSource }[]; credentials: { key: string; service?: string }[] };

function access(world: World, path: string): Access {
  const p = create(PageAccessSchema, world.pages.getPage(path).page);
  return { path: p.path, artifactId: p.artifactId, documentId: p.documentId, artifactSdk: p.artifactSdk, directPreview: p.directPreview, updateDismissed: p.updateDismissed, trusted: p.trusted, trustedByUser: p.trustedByUser, trustRevision: p.trustRevision, trustHistory: p.trustHistory, ownerThread: p.ownerThread, owners: p.owners.map((o) => ({ threadId: o.threadId, source: o.source })), credentials: world.pages.credentials(path) };
}

/** PageView: page.get's and page.trust's JSON. */
function pageView(a: Access) {
  return {
    path: a.path,
    trusted: a.trusted,
    trustedByUser: a.trustedByUser,
    ...(a.trustRevision ? { etag: a.trustRevision } : {}),
    restoresKeys: a.trustHistory === "restore",
    credentials: a.credentials.map((c) => ({ key: c.key, ...(c.service ? { service: c.service } : {}) })),
    ...(a.artifactId ? { artifactId: a.artifactId } : {}),
    ...(a.documentId ? { documentId: a.documentId } : {}),
    artifactSdk: a.artifactSdk,
    directPreview: a.directPreview,
    updateDismissed: a.updateDismissed,
    owners: a.owners.map((o) => ({ threadId: o.threadId, source: HOW[o.source] ?? "" })),
  };
}

/** PageCheck: page.check's JSON (commands_page_check_json.go). */
function pageCheckJson(res: CheckedPage) {
  const r = res.report;
  return {
    path: res.path,
    width: res.width,
    ...(res.threadId ? { threadId: res.threadId } : {}),
    ...(r ? {
      report: {
        loaded: r.loaded,
        ...(r.loader ? { loader: r.loader === "error" ? "failed" : r.loader } : {}),
        problems: r.problems.map((p) => ({ kind: p.kind, ...(p.call ? { call: p.call } : {}), ...(p.code ? { code: p.code } : {}), message: p.message, ...(p.where ? { where: p.where } : {}), count: Math.max(p.count, 1) })),
        height: r.height,
        pageHeight: r.pageHeight,
        resized: r.resized,
        settleMs: r.settleMs,
        settled: r.settled,
        busy: r.busy,
        storageWrites: r.storageWrites,
        calls: r.calls,
        ...(r.failure ? { failure: r.failure } : {}),
        ...(r.shotError ? { shotError: r.shotError } : {}),
      },
    } : {}),
    ...(res.png.length > 0 ? { shot: { contents: Buffer.from(res.png).toString("base64"), mime: "image/png" } } : {}),
  };
}

/** pageMessage: a page's state in a few lines. */
function pageMessage(a: Access): string {
  let b = `${a.path}\n`;
  if (a.trustedByUser) b += "Trusted by you: it may use Code Foundry";
  else if (a.trusted) b += "Trusted, created in Code Foundry: it may use Code Foundry";
  else b += "Not trusted: shown in a sandbox, without Code Foundry";
  const [first] = a.owners;
  if (!first) b += "\nowner: none";
  else if (a.owners.length === 1) b += `\nowner: thread ${a.ownerThread} (${ownerWhy(HOW[first.source])})`;
  else b += `\nowners: ${a.owners.map((o) => `thread ${o.threadId} (${ownerWhy(HOW[o.source])})`).join(", ")}: a view of one of them acts for that thread, any other for ${a.ownerThread}`;
  for (const { key, service } of a.credentials) b += `\nsaved key: ${key}${service ? ` (only for ${service})` : ""}`;
  return b;
}

const pageResult = (a: Access) => Promise.resolve({ message: pageMessage(a), resultJson: JSON.stringify(pageView(a)) });

/** time.ParseDuration, in milliseconds; undefined when it is not one. */
function parseGoDuration(s: string): number | undefined {
  const units: Record<string, number> = { ns: 1e-6, us: 1e-3, "µs": 1e-3, "μs": 1e-3, ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
  const m = /^([-+]?)((?:(?:\d+\.?\d*|\.\d+)(?:ns|us|µs|μs|ms|s|m|h))+|0)$/.exec(s);
  if (!m) return undefined;
  if (m[2] === "0") return 0;
  let total = 0;
  for (const part of (m[2] ?? "").matchAll(/(\d+\.?\d*|\.\d+)(ns|us|µs|μs|ms|s|m|h)/g)) total += Number(part[1]) * (units[part[2] ?? ""] ?? 0);
  return m[1] === "-" ? -total : total;
}

/** command.Failed: the command ran and failed on its own terms. */
const failed = (err: ConnectError) => new CommandError("unavailable", err.rawMessage, true);

function pageCommands(world: World): CommandEntry[] {
  return [
    verb("page.trust", { run: (ctx, args) => {
      if (!byUser(ctx)) {
        throw new ConnectError("only the user can change page trust", Code.PermissionDenied);
      }
      world.pages.setTrust({ path: args.path ?? "", revision: args.etag ?? "", action: args.action ?? "" });
      return pageResult(access(world, args.path ?? ""));
    } }),
    verb("page.update.dismiss", { run: (ctx, args) => {
      if (!byUser(ctx)) {
        throw new ConnectError("only the user can keep a page as it is", Code.PermissionDenied);
      }
      world.pages.dismissUpdate(args.path ?? "");
      return pageMessage(access(world, args.path ?? ""));
    } }),
    verb("page.get", { run: (_ctx, a) => pageResult(access(world, a.path ?? "")) }),
    verb("page.check", {
      run: async (ctx, a) => {
        // A page checking a page (itself, most likely) would render it again and again.
        if (ctx?.origin === CallOrigin.PAGE || callerUnnamed(ctx)) throw new ConnectError("a page cannot check a page: run page.check from the CLI", Code.PermissionDenied);
        const width = Number(a.width ?? "720");
        if (width < 280 || width > 1600) throw new CommandError("invalid", `--width ${String(width)} is out of bounds (280 to 1600)`);
        const settle = parseGoDuration(a.settle ?? "");
        if (settle === undefined || settle <= 0 || settle > 10_000) throw new CommandError("invalid", `${goQuote(a.settle ?? "")} is not a duration up to 10s (2s, 500ms)`);
        const shotPath = a.shot ?? "";
        let res;
        try {
          res = await world.pages.checkPage(world.shots, { path: a.path ?? "", threadId: a.thread ?? "", width, settleMs: Math.trunc(settle), png: shotPath !== "" }, callSignal(ctx));
        } catch (err) {
          // No window, a page nobody may run, no answer in time: a state, not a usage mistake.
          if (err instanceof ConnectError && [Code.FailedPrecondition, Code.DeadlineExceeded, Code.Unavailable].includes(err.code)) throw failed(err);
          throw err;
        }
        return { message: formatPageCheck(res, shotPath), resultJson: JSON.stringify(pageCheckJson(res)), ...(pageCheckFailed(res.report) ? { exitCode: 1 } : {}) };
      },
    }),
  ];
}

// ---- file.export (commands_file_export.go) ----

/** MaxExportBytes: the bridge's cap on a call. */
const MAX_EXPORT_BYTES = 256 * 1024;

/** exportPath: relative, inside the checkout as spelled, no name starting with a dot. */
function exportPath(p: string): string {
  if (p.trim() === "") throw new CommandError("invalid", "needs a file name");
  if (p.startsWith("/") || p.startsWith("~")) throw new CommandError("invalid", `${goQuote(p)} is not relative: give a file name, or a path inside the thread's checkout`);
  const out: string[] = [];
  let local = true;
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg !== "..") out.push(seg);
    else if (out.pop() === undefined) local = false;
  }
  if (!local || out.length === 0) throw new CommandError("invalid", `${goQuote(p)} leads outside the thread's checkout`);
  if (out.some((seg) => seg.startsWith("."))) throw new CommandError("invalid", `${goQuote(p)} has a name starting with a dot, where programs keep their settings: choose another name`);
  return out.join("/");
}

/** base64.StdEncoding.DecodeString's refusal: the byte it stopped at. */
function base64Error(s: string): string | undefined {
  const bad = s.search(/[^A-Za-z0-9+/=]/);
  if (bad >= 0) return `illegal base64 data at input byte ${String(bad)}`;
  const pad = s.indexOf("=");
  if (pad >= 0 && (!/^=*$/.test(s.slice(pad)) || s.length % 4 !== 0 || s.length - pad > 2)) return `illegal base64 data at input byte ${String(pad)}`;
  if (s.length % 4 !== 0) return `illegal base64 data at input byte ${String(s.length - (s.length % 4 === 1 ? 1 : 0))}`;
  return undefined;
}

/** exportContents: text or base64, exactly one, within the cap. */
function exportContents(ctx: UiContext | undefined, a: Record<string, string>): Uint8Array {
  const text = givenArg(ctx, "text") || blankArg(ctx, "text");
  const enc = givenArg(ctx, "base64") || blankArg(ctx, "base64");
  let b: Uint8Array;
  if (text && enc) throw new CommandError("invalid", "pass the contents once: --text or --base64");
  if (text) b = new TextEncoder().encode(a.text ?? "");
  else if (enc) {
    const why = base64Error(a.base64 ?? "");
    if (why) throw new CommandError("invalid", `is not base64: ${why}`);
    b = Uint8Array.from(Buffer.from(a.base64 ?? "", "base64"));
  } else throw new CommandError("invalid", "needs the contents: --text, or --base64 for bytes");
  if (b.length > MAX_EXPORT_BYTES) throw new CommandError("invalid", `the contents are ${String(b.length)} bytes, at most ${String(MAX_EXPORT_BYTES)} (256 KiB)`);
  return b;
}

/** exportError: the writer's InvalidArgument as the path arg's. */
function exportError(err: unknown): unknown {
  if (err instanceof ConnectError && err.code === Code.InvalidArgument) return new CommandError("invalid", err.rawMessage.replace(/^invalid argument: /, ""));
  return err;
}

function exportCommand(world: World): CommandEntry {
  /** exportCall: the contents, the checkout and what is at the target now. */
  const plan = (ctx: UiContext | undefined, a: Record<string, string>) => {
    const contents = exportContents(ctx, a);
    const rel = exportPath(a.path ?? "");
    const id = a.thread ?? "";
    if (!id) throw new CommandError("invalid", "needs a thread whose checkout to save in (--thread, or run it inside a thread)");
    const dir = world.thread(id).worktreePath;
    if (!dir) throw new ConnectError(`thread ${id} has no checkout yet`, Code.FailedPrecondition);
    const files = disk(world);
    let target: ReturnType<MockFiles["lookupWrite"]>;
    try {
      target = files.lookupWrite(dir, rel, dir);
      guardExport(target.path);
    } catch (err) {
      throw exportError(err);
    }
    return { dir, rel, contents, target, files };
  };
  const tryPlan = (ctx: UiContext | undefined, a: Record<string, string>) => {
    try {
      return plan(ctx, a);
    } catch {
      return undefined;
    }
  };
  return verb("file.export", {
    when: (c) => Boolean(c?.activeThreadId),
    callDetail: (ctx, a) => {
      const p = plan(ctx, a);
      return `Saves ${byteSize(p.contents.length)} to ${p.target.path}`;
    },
    // Run reports an error.
    confirmIf: (ctx, a) => tryPlan(ctx, a)?.target.notFound === false,
    confirm: (ctx, a) => {
      const p = tryPlan(ctx, a);
      return p ? `Replace ${p.target.path}? A file is there already (${byteSize(p.target.size)}); it becomes ${byteSize(p.contents.length)}.` : "";
    },
    confirmBind: (ctx, a) => {
      const p = tryPlan(ctx, a);
      return p && !p.target.notFound ? `${String(p.target.size)}:${String(p.target.modifiedAt)}` : "";
    },
    run: (ctx, a) => {
      const p = plan(ctx, a);
      const req = { baseDir: p.dir, path: p.rel, contents: p.contents, size: 0n, modifiedAt: 0n, force: false, create: false };
      const replaces = a.replaces ?? "";
      let replace = false;
      if (replaces !== "") {
        const m = /^([-+]?\d+):([-+]?\d+)$/.exec(replaces);
        if (!m) throw new CommandError("invalid", "is set by the confirmation; leave it out");
        req.size = BigInt(m[1] ?? "0");
        req.modifiedAt = BigInt(m[2] ?? "0");
        replace = true;
      } else if (confirmedIn(ctx) && !callerUnnamed(ctx)) req.force = true;
      else req.create = true;
      let written: ReturnType<MockFiles["writeFile"]>;
      try {
        guardExport(p.files.lookupWrite(p.dir, p.rel, p.dir).path);
        written = p.files.writeFile(req, p.dir);
      } catch (err) {
        throw exportError(err);
      }
      if (written.conflict && replace) throw new ConnectError(`${p.target.path} changed since you were asked; nothing was saved, so ask again`, Code.FailedPrecondition);
      if (written.conflict) throw new ConnectError(`${p.target.path} exists now; nothing was saved, so ask again`, Code.FailedPrecondition);
      const replaced = !p.target.notFound;
      const size = Number(written.size ?? 0n);
      return Promise.resolve({
        message: `${replaced ? "replaced" : "saved"} ${written.resolvedPath ?? p.target.path} (${byteSize(size)})`,
        resultJson: JSON.stringify({ path: written.resolvedPath ?? p.target.path, size, replaced }),
      });
    },
  });
}

/** Filesystem.exportGuarded: the preview's guard over where an export lands. */
function guardExport(p: string): void {
  if (previewGuarded(p)) throw new ConnectError(`${p} is in a protected folder (Code Foundry's own data, credentials or ~/Library)`, Code.InvalidArgument);
}

/**
 * page.export (commands_page_export.go). The daemon reads the page through its pages listener and
 * puts its styles, scripts and images in; the mock writes the page's own text, and says what the
 * daemon leaves out of it: the bridge and the page library's React modules.
 */
function pageExportCommand(world: World): CommandEntry {
  const target = (a: Record<string, string>) => {
    const to = a.to ?? "", slash = to.lastIndexOf("/"), name = to.slice(slash + 1), dir = to.slice(0, slash);
    if (!/\.html?$/i.test(to)) throw new CommandError("invalid", `${to} is not an .html or .htm file`);
    if (name.startsWith(".")) throw new CommandError("invalid", `${to} starts with a dot, where programs keep their settings: choose another name`);
    const files = disk(world);
    try {
      const t = files.lookupWrite(dir, name, dir);
      guardExport(t.path);
      return { dir, name, t, files };
    } catch (err) {
      throw exportError(err);
    }
  };
  const tryTarget = (a: Record<string, string>) => {
    try {
      return target(a);
    } catch {
      return undefined;
    }
  };
  return verb("page.export", {
    confirmIf: (_ctx, a) => tryTarget(a)?.t.notFound === false,
    confirm: (_ctx, a) => {
      const t = tryTarget(a)?.t;
      return t ? `Replace ${t.path}? A file is there already (${byteSize(t.size)}).` : "";
    },
    confirmBind: (_ctx, a) => {
      const t = tryTarget(a)?.t;
      return t && !t.notFound ? `${String(t.size)}:${String(t.modifiedAt)}` : "";
    },
    run: (ctx, a) => {
      const path = a.path ?? "";
      if (!/\.html?$/i.test(path)) throw new CommandError("invalid", `${path} is not an .html or .htm file`);
      const { dir, name, t, files } = target(a);
      try {
        files.previewFile("", path, true);
      } catch (err) {
        throw exportError(err);
      }
      const text = files.textOf(files.realOf(path)) ?? "";
      const warnings: string[] = [];
      for (const m of text.matchAll(/<script[^>]*\ssrc=["']?(\/cf\/(?:v1\/)?[\w./-]+\.js)/gi)) {
        const src = m[1] ?? "";
        if (/\/bridge\.js$/.test(src)) warnings.push(`the bridge (${src}) is left out: only the app answers it, so what the page asks of the app does not come`);
        else if (!/\/tailwind\.js$/.test(src)) {
          warnings.push(`the page runs on the page library's React modules (${src}), which are hundreds of files and do not go into one: the file has the page's styles, not what those scripts draw. page.open --browser shows all of it`);
        }
      }
      const req = { baseDir: dir, path: name, contents: new TextEncoder().encode(text), size: 0n, modifiedAt: 0n, force: false, create: false };
      const replaces = a.replaces ?? "";
      if (replaces !== "") {
        const m = /^([-+]?\d+):([-+]?\d+)$/.exec(replaces);
        if (!m) throw new CommandError("invalid", "argument \"replaces\" names no file that was asked about");
        req.size = BigInt(m[1] ?? "0");
        req.modifiedAt = BigInt(m[2] ?? "0");
      } else if (confirmedIn(ctx) && !callerUnnamed(ctx)) req.force = true;
      else req.create = true;
      let written: ReturnType<MockFiles["writeFile"]>;
      try {
        written = files.writeFile(req, dir);
      } catch (err) {
        throw exportError(err);
      }
      if (written.conflict && replaces !== "") throw new ConnectError(`${t.path} changed since you were asked; nothing was written, so ask again`, Code.FailedPrecondition);
      if (written.conflict) throw new ConnectError(`${t.path} exists now; nothing was written, so ask again`, Code.FailedPrecondition);
      const size = Number(written.size ?? 0n), out = written.resolvedPath ?? t.path;
      return Promise.resolve({
        message: [`wrote ${out} (${byteSize(size)})`, ...warnings.map((w) => `warning: ${w}`)].join("\n"),
        resultJson: JSON.stringify({ path: out, size, replaced: !t.notFound, warnings }),
      });
    },
  });
}

/** commands_file_open_in.go: a file or folder in an editor, or in Finder. A workspace's folder and the settings file are the app's own: Finder shows them without an op. */
function fileOpenIn(world: World): CommandEntry {
  return verb("file.open-in", {
    when: (c) => !!c?.activeWorktreePath || !!c?.activeWorkspaceId || !c?.activeView || c.activeView === "projects",
    whyUnavailable: () => "no worktree or workspace is active",
    run: async (ctx, a) => {
      const app = (a.app ?? "").trim();
      const line = Number(a.line ?? "0");
      if (line < 0) throw new CommandError("invalid", `invalid argument "line": line ${String(line)} is negative`);
      let dir = a.base ?? "", path = a.path ?? "", own = false;
      if (a.settings === "true") {
        if (givenArg(ctx, "path") || givenArg(ctx, "workspace")) throw new CommandError("invalid", `invalid argument "settings": the settings file is the path: give no other`);
        path = world.settings.snapshot().path ?? "";
        dir = path.slice(0, path.lastIndexOf("/"));
        own = true;
      } else if ((a.workspace ?? "").trim() || (!dir && ctx?.activeWorkspaceId)) {
        dir = world.workspaceDirOf(findWorkspace(world, (a.workspace ?? "").trim() || (ctx?.activeWorkspaceId ?? "")));
        own = true;
      }
      if (!dir) throw new CommandError("invalid", `invalid argument "base": name what to open: a path, --base, or --workspace`);
      if (app === FINDER && own) return { message: `revealed ${path || dir}`, resultJson: "" };
      const out = gitOpResult(await (app === FINDER ? revealOp(world, dir, path) : openEditorOp(world, dir, path, line, app)));
      return { message: out.message, resultJson: "" };
    },
  });
}

const FINDER = "com.apple.finder";

export const commands: AreaCommands = (world) => [
  verb("file.goto", {
    when: canFindFiles,
    whyUnavailable: whyNoFind,
    run: (ctx, a) => showView(world, ctx, "file.goto", a.query || a.text === "true" ? { query: a.query ?? "", ...(a.text === "true" && { text: "true" }) } : undefined),
  }),
  // commands_view_find.go: the window's find bars, of a terminal or a File tab.
  verb("view.find", {
    rows: Object.fromEntries(
      (["terminal", "file"] as const).flatMap((at) => ["", " next", " previous"].map((to) => [`view.find ${at}${to}`, { when: at === "terminal" ? canFindInTerminal : canSearchFile }])),
    ),
    run: (ctx, a) => showView(world, ctx, "view.find", { in: a.in ?? "", ...(a.to && { to: a.to }) }),
  }),
  fileOpenIn(world),
  verb("file.apps", {
    run: async () => {
      const list = (await world.operationResult("file.apps")) as { items: { name: string; bundleId: string; path: string }[] };
      return { message: editorTable(list.items), resultJson: JSON.stringify(list) };
    },
  }),
  ...["page.find", "page.find.next", "page.find.previous"].map((name) => verb(name, { run: (ctx) => showView(world, ctx, name) })),
  // Listed for the chord; the window presents it, and anything that invokes it is refused.
  verb("file.save", {
    run: () => {
      throw new CommandError("unavailable", "file.save: not available in this context: only the user can save a draft, from the window");
    },
  }),
  exportCommand(world),
  pageExportCommand(world),
  ...pageCommands(world),
];

// ---- RPCs ----

export const filesystemService: AreaService<typeof FilesystemService> = (world) => ({
  viewableFiles: (req) => {
    const paths: string[] = [];
    const missing: string[] = [];
    for (const path of req.paths) {
      const result = probe(disk(world), path);
      if (result === "viewable") paths.push(path);
      if (result === "missing") missing.push(path);
    }
    return { paths, missing };
  },
  inferFiles: (req) => {
    const sources = resolveSources(world.projects, req.sources);
    const patterns = world.settings.list("files.include_ignored");
    const lists = sources.map((src) => sourceEntries(src, patterns).filter((f) => !f.isDir));
    const limit = req.choices ? 50 : 2;
    const results = req.paths.map((path) => {
      const matches = [];
      for (const [i, src] of sources.entries()) {
        if (i === 1 && matches.length) break;
        for (const file of lists[i] ?? []) {
          if (file.path !== path && !file.path.endsWith("/" + path)) continue;
          if (probe(disk(world), src.checkout + "/" + file.path) !== "viewable") continue;
          matches.push({ ...file, checkout: src.checkout, projectId: src.project.id });
        }
      }
      return { path, matches: matches.slice(req.offset, req.offset + limit), more: req.choices && matches.length > req.offset + limit };
    });
    return { results };
  },
  readFile: (req) => disk(world).readFile(req.baseDir, req.path, req.maxBytes, req.tail),
  writeFile: (req) => disk(world).writeFile(req),
  // With who owns the page and whether it is trusted (mock/pages.ts).
  previewFile: (req) => {
    const r = disk(world).previewFile(req.baseDir, req.path, req.grantHost);
    return { url: r.url, scope: r.scope, singleFile: r.singleFile, page: world.pages.previewPage(r.resolvedPath) };
  },
  streamFile: (req) => disk(world).streamFile(req.baseDir, req.path),
  suggestIncludeIgnored: (req) => {
    if (req.limit < 0) throw new ConnectError(`limit ${String(req.limit)} is negative`, Code.InvalidArgument);
    const p = resolveCheckout(world.projects, req.projectId, "");
    const project = world.projects.get(p.id);
    if (project?.git === false) throw new ConnectError(`project ${project.name} is not a git repository, so it has no ignored files`, Code.FailedPrecondition);
    const effective = [...world.settings.list("files.include_ignored"), ...(project?.includeIgnored ?? [])];
    return suggestIncludeIgnored(p.id, true, effective, req.text, req.limit);
  },
});

export const pageService: AreaService<typeof PageService> = (world) => ({
  getPage: (req) => world.pages.getPage(req.path, req.documentId),
  readArtifactResource: async (req, ctx) => ({ dataJson: await artifactResource(world, req.query, ctx.signal) }),
  holdArtifact: (req, ctx) => holdArtifact(world, req, ctx.signal),
  ...artifactActionHandlers(world),
  pageStorage: (req) => world.pages.pageStorage(req.path),
  setPageStorage: (req) => world.pages.setPageStorage(req.path, req.key, req.value),
  artifactCredential: (req) => world.pages.credential(req),
});

export const projectService: AreaService<typeof ProjectService> = (world) => ({
  compareWorktree: (req) => disk(world).compare(req.projectId, req.path, req.base, req.head, req.paths),
  getWorktreeCompareFile: (req) => disk(world).compareFile(req.projectId, req.path, req.base, req.head, req.file, req.oldPath),
  listCompareCommits: (req) => disk(world).compareCommits(req.projectId, req.path, req.base, req.head),
  getCompareCommit: (req) => disk(world).compareCommitBody(req.projectId, req.path, req.sha),
});

