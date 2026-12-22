/**
 * Files, previews, media, pages and the page bridge: FilesystemService, PageService,
 * ProjectService's compare RPCs, and the file and page verbs, as the daemon serves them
 * (internal/api filesystem*.go, page*.go, project_compare.go; internal/command
 * commands_file_export.go, commands_page*.go, commands_view_inline.go,
 * commands_view_file_*.go, commands_view_projects.go).
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). The disk is mock/files.ts (world.files), the page store
 * mock/pages.ts (world.pages).
 */
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError, type HandlerContext } from "@connectrpc/connect";
import { CallOrigin, type UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import type { FilesystemService } from "../../src/gen/codefoundry/v1/filesystem_pb";
import { CheckPageResponseSchema, PageAccessSchema, type CheckPageResponse, PageOwnerSource, type PageAccess, type PageService } from "../../src/gen/codefoundry/v1/page_pb";
import type { ProjectService } from "../../src/gen/codefoundry/v1/project_pb";
import { ThreadService, type ShowThreadHtmlResponse } from "../../src/gen/codefoundry/v1/thread_pb";
import { artifactActionHandlers } from "../artifactActions";
import { artifactResource, holdArtifact } from "../artifactResources";
import { verb, type CommandEntry } from "../command";
import { CommandError } from "../errors";
import { resolveCheckout, resolveSources, sourceEntries } from "../filesystem";
import { guarded as previewGuarded } from "../fsRules";
import type { MockFiles } from "../files";
import { splitIncludeSetting, suggestIncludeIgnored } from "../includeIgnored";
import { blankArg, byteSize, callerThread, callSignal, confirmedIn, fromWindow, givenArg, goQuote, callerUnnamed } from "../invoke";
import { probe } from "../pageFiles";
import { formatPageCheck, nextCheckLine, pageCheckFailed, pageWarnings, WARN_SHOWN_BEFORE } from "../pageChecks";
import type { World } from "../world";
import type { AreaCommands, AreaService } from "./area";
import { areaService } from "./index";
import { readCheck, showTab } from "./layout";

/** The mock's disk (mock/files.ts), which mock/server.ts hands the world. */
function disk(world: World): MockFiles {
  if (!world.files) throw new ConnectError("no file exports here", Code.Unimplemented);
  return world.files;
}

/** EmitTo(ShowView name).CLIResult (mock/emit.ts). */
const showView = (world: World, ctx: UiContext | undefined, name: string) => world.emitTo({ intent: { case: "showView", value: { name } } }).cliResult(ctx);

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

/** PageView: page.get's and page.trust.set's JSON. */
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
function pageCheckJson(res: CheckPageResponse) {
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
    verb("page.trust.set", { run: (ctx, args) => {
      if (!fromWindow(ctx) && !(ctx?.origin === CallOrigin.CLI && !callerThread(ctx))) {
        throw new ConnectError("only the user can change page trust", Code.PermissionDenied);
      }
      world.pages.setTrust({ path: args.path ?? "", revision: args.etag ?? "", action: args.action ?? "" });
      return pageResult(access(world, args.path ?? ""));
    } }),
    verb("page.update.dismiss", { run: (ctx, args) => {
      if (!fromWindow(ctx) && !(ctx?.origin === CallOrigin.CLI && !callerThread(ctx))) {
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
          res = create(CheckPageResponseSchema, await world.pages.checkPage(world.shots, { path: a.path ?? "", threadId: a.thread ?? "", width, settleMs: Math.trunc(settle), png: shotPath !== "" }, callSignal(ctx)));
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

// ---- view.inline (commands_view_inline.go) ----

/** pageReadMax: how much of a page pageWarnings reads. */
const PAGE_READ_MAX = 256n << 10n;

/** ThreadService.ShowHtml as the server and the areas serve it (the conversation's). */
async function showHtml(world: World, req: { threadId: string; path: string; title: string; icon?: string; description?: string; thumbnail?: string; markup?: string; again: boolean; panel: boolean }): Promise<Partial<ShowThreadHtmlResponse>> {
  const impl = areaService(ThreadService, world, {}).showHtml;
  if (!impl) throw new CommandError("unavailable", "ShowHtml is not served");
  return (await impl(req as Parameters<typeof impl>[0], {} as HandlerContext)) as Partial<ShowThreadHtmlResponse>;
}

function inlineCommand(world: World): CommandEntry {
  return verb("view.inline", {
    // The CLI outside a thread too, so it reaches "needs a thread" (and works there with --thread).
    when: (c) => !c?.activeView || Boolean(c.activeThreadId),
    run: async (ctx, a) => {
      const id = a.thread ?? "";
      if (!id) throw new CommandError("invalid", "needs a thread to show it in (--thread, or run it inside a thread)");
      const t = world.thread(id);
      const name = t.name || id;
      const path = a.path ?? "";
      const again = a.again === "true";
      const panel = a.panel === "true";
      world.pages.refuseSelfContained(t.worktreePath, path);
      const res = await showHtml(world, { threadId: id, path, title: a.title ?? "", icon: a.icon ?? "", description: a.description ?? "", thumbnail: a.thumbnail ?? "", again, panel });
      const html = res.item?.payload.case === "html" ? res.item.payload.value : undefined;
      const out: { thread: string; item: string; path: string; panel?: Record<string, unknown>; reused?: boolean; warnings?: string[] } = {
        thread: id,
        item: res.item?.id ?? "",
        path: html?.path || path,
        ...(res.reused ? { reused: true } : {}),
      };
      // pageWarnings: the page as Files reads it; nothing when it cannot be read.
      let warnings: string[] = [];
      try {
        const r = disk(world).readFile(html?.baseDir ?? "", path, PAGE_READ_MAX);
        if (!r.notFound && !r.isDir) warnings = pageWarnings(new TextDecoder().decode(r.contents));
      } catch {
        warnings = [];
      }
      // What is said of the showing is no check of the file.
      const checks = warnings.length;
      if (res.earlierItemId && !again) warnings.push(WARN_SHOWN_BEFORE.replace("%s", res.earlierItemId));
      let msg = `shown ${out.path} in thread ${name}`;
      if (out.reused) {
        msg = `updated the page already shown in thread ${name} (${out.path}): its link opens the latest file and no new link was added; run view.inline only for a new file`;
      }
      if (panel) {
        // view.open.file's tab beside the thread (showItem with fileCheck).
        let placed: ReturnType<typeof showTab>;
        try {
          placed = showTab(world, ctx, a, id, "file", (t) => readCheck(world, ctx, t, a).params);
        } catch (err) {
          if (err instanceof ConnectError) throw new ConnectError(`shown inline, but not in a tab: ${err.rawMessage}`, err.code);
          throw err;
        }
        const p = JSON.parse(placed.resultJson) as { windows: number; tabId?: string };
        out.panel = p;
        msg = out.reused ? `opened ${out.path} in tab ${p.tabId ?? ""} beside thread ${name}; the thread already has a link to it` : `${msg} and in tab ${p.tabId ?? ""} beside it`;
        if (p.windows === 0) msg += "; no app window is open";
      }
      if (warnings.length > 0) out.warnings = warnings;
      // InlineResult's field order.
      const json = { threadId: out.thread, itemId: out.item, path: out.path, ...(out.panel ? { panel: out.panel } : {}), ...(out.reused ? { reused: true } : {}), warnings: out.warnings ?? [] };
      msg += `\n${nextCheckLine(path, checks)}`;
      return { message: msg, resultJson: JSON.stringify(json), warnings };
    },
  });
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

export const commands: AreaCommands = (world) => [
  verb("file.find", { when: canFindFiles, whyUnavailable: whyNoFind, run: (ctx) => showView(world, ctx, "file.find") }),
  verb("file.find.text", { when: canFindFiles, whyUnavailable: whyNoFind, run: (ctx) => showView(world, ctx, "file.find.text") }),
  ...["file.search", "file.search.next", "file.search.previous"].map((name) => verb(name, { when: canSearchFile, whyUnavailable: () => "no thread is on screen", run: (ctx) => showView(world, ctx, name) })),
  ...["page.find", "page.find.next", "page.find.previous"].map((name) => verb(name, { run: (ctx) => showView(world, ctx, name) })),
  // Listed for the chord; the window presents it, and anything that invokes it is refused.
  verb("file.save", {
    run: () => {
      throw new CommandError("unavailable", "file.save: not available in this context: only the user can save a draft, from the window");
    },
  }),
  exportCommand(world),
  ...pageCommands(world),
  inlineCommand(world),
  verb("view.visual", {
    when: (c) => !c?.activeView || Boolean(c.activeThreadId),
    run: async (_ctx, a) => {
      const thread = a.thread ?? "";
      if (!thread || !a.html?.trim()) throw new CommandError("invalid", "needs a thread and HTML");
      world.thread(thread);
      const res = await showHtml(world, { threadId: thread, path: "", title: a.title ?? "", markup: a.html, again: false, panel: false });
      const item = res.item?.id ?? "";
      return { message: `shown visual ${item} in thread ${thread}`, resultJson: JSON.stringify({ threadId: thread, itemId: item }) };
    },
  }),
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
    const patterns = splitIncludeSetting(world.settings.value("files.include_ignored"));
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
    const effective = [...splitIncludeSetting(world.settings.value("files.include_ignored")), ...(project?.includeIgnored ?? [])];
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
  checkPage: (req, ctx) => world.pages.checkPage(world.shots, req, ctx.signal),
});

export const projectService: AreaService<typeof ProjectService> = (world) => ({
  compareWorktree: (req) => disk(world).compare(req.projectId, req.path, req.base, req.head, req.paths),
  getWorktreeCompareFile: (req) => disk(world).compareFile(req.projectId, req.path, req.base, req.head, req.file, req.oldPath),
  listCompareCommits: (req) => disk(world).compareCommits(req.projectId, req.path, req.base, req.head),
  getCompareCommit: (req) => disk(world).compareCommitBody(req.projectId, req.path, req.sha),
});

