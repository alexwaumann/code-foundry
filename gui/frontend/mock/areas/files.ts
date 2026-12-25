/**
 * Files, previews, media, pages and the page bridge: FilesystemService, PageService,
 * ProjectService's compare RPCs, and the file and page verbs, as the daemon serves them
 * (internal/api filesystem*.go, page*.go, project_compare.go; internal/command
 * commands_file_write.go, commands_page*.go, commands_view_file_*.go,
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
import { askingThread, blankArg, byteSize, byUser, callSignal, confirmedIn, fromWindow, givenArg, goQuote, callerUnnamed, viewFile, viewOf } from "../invoke";
import { SaveDialogEnded, type SaveDialogAnswer } from "../saveDialogs";
import { tildePath } from "../requests";
import { probe } from "../pageFiles";
import { MAX_TEXT, MAX_TOTAL } from "../unsaved";
import { answerAsks, fileAsks } from "../fileAsks";
import { formatPageCheck, pageCheckFailed, type CheckedPage } from "../pageChecks";
import type { World } from "../world";
import type { AreaCommands, AreaService } from "./area";
import { editorTable, gitOpResult, openEditorOp, revealOp } from "./projectGitOps";
import { findWorkspace } from "./projectWorkspaces";

/** The mock's disk (mock/files.ts), which mock/server.ts hands the world. */
function disk(world: World): MockFiles {
  if (!world.files) throw new ConnectError("no file writes here", Code.Unimplemented);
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

// ---- file.write (commands_file_write.go) ----

/** MaxWriteBytes: what the File tab edits. */
const MAX_WRITE_BYTES = 1 << 20;

/** base64.StdEncoding.DecodeString's refusal: the byte it stopped at. */
function base64Error(s: string): string | undefined {
  const bad = s.search(/[^A-Za-z0-9+/=]/);
  if (bad >= 0) return `illegal base64 data at input byte ${String(bad)}`;
  const pad = s.indexOf("=");
  if (pad >= 0 && (!/^=*$/.test(s.slice(pad)) || s.length % 4 !== 0 || s.length - pad > 2)) return `illegal base64 data at input byte ${String(pad)}`;
  if (s.length % 4 !== 0) return `illegal base64 data at input byte ${String(s.length - (s.length % 4 === 1 ? 1 : 0))}`;
  return undefined;
}

/** writeContents: --text or --contents in base64, exactly one, within the cap. An empty text is an empty file. */
function writeContents(ctx: UiContext | undefined, a: Record<string, string>): Uint8Array {
  const text = givenArg(ctx, "text") || blankArg(ctx, "text");
  const enc = givenArg(ctx, "contents") || blankArg(ctx, "contents");
  let b: Uint8Array;
  if (text && enc) throw new CommandError("invalid", "pass what the file holds once: --text or --contents");
  if (text) b = new TextEncoder().encode(a.text ?? "");
  else if (enc) {
    const s = a.contents ?? "";
    // base64.StdEncoding.DecodedLen, before decoding it.
    const n = Math.floor(s.length / 4) * 3;
    if (n > MAX_WRITE_BYTES + 2) throw new CommandError("invalid", `${byteSize(n)}, at most ${byteSize(MAX_WRITE_BYTES)}`);
    const why = base64Error(s);
    if (why) throw new CommandError("invalid", `is not base64: ${why}`);
    b = Uint8Array.from(Buffer.from(s, "base64"));
  } else throw new CommandError("invalid", "needs what the file is to hold: --text, or --contents in base64 for bytes");
  if (b.length > MAX_WRITE_BYTES) throw new CommandError("invalid", `${byteSize(b.length)}, at most ${byteSize(MAX_WRITE_BYTES)}`);
  return b;
}

/** exportError: the writer's InvalidArgument as the path arg's. */
function exportError(err: unknown): unknown {
  if (err instanceof ConnectError && err.code === Code.InvalidArgument) return new CommandError("invalid", err.rawMessage.replace(/^invalid argument: /, ""));
  return err;
}

/** writeConflict: why nothing was written, and what to pass to write it after all. */
function writeConflict(etag: string, create: boolean, at: string, found: { etag?: string; notFound?: boolean }): string {
  if (etag && found.notFound) return `nothing is at ${at} now, so nothing was written: to make the file again, leave the etag out`;
  if (etag) return `${at} changed since that etag, so nothing was written: read it again, and pass its etag now, ${found.etag ?? ""}, to replace it`;
  if (found.notFound) return `${at} is there already, and nothing was written`;
  if (create) return `${at} is there already, so create wrote nothing: its etag is ${found.etag ?? ""}`;
  return `${at} is there already, so nothing was written: to replace it, pass etag ${found.etag ?? ""}, which it has now`;
}

/** saveConflict: why the unsaved text was not written, and what to pass to write it after all. */
function saveConflict(create: boolean, at: string, found: { etag?: string; notFound?: boolean }): string {
  if (found.notFound && create) return `${at} is there now, and the unsaved text was not written`;
  if (found.notFound) return `nothing is at ${at} now, so the unsaved text was not written: pass create to make the file again`;
  if (create) return `${at} is there now, so the unsaved text was not written: pass etag ${found.etag ?? ""}, which it has now, to replace it`;
  return `${at} changed since the unsaved text was typed over it, so nothing was written: pass etag ${found.etag ?? ""}, which it has now, to replace it`;
}

/** file.write without text: the window, or a view of the file's own File tab, saves the unsaved text it handed in, over the file it was typed over unless etag or create says otherwise. */
function saveUnsaved(world: World, ctx: UiContext | undefined, a: Record<string, string>) {
  const files = disk(world);
  const path = a.path ?? "", real = files.realOf(path);
  if (viewFile(ctx) && !mayHoldText(ctx, real)) throw notTheirs(ctx, "file.write without text saves", path);
  if (!mayHoldText(ctx, real)) {
    throw new CommandError("invalid", "needs what the file is to hold: --text, or --contents in base64 for bytes. Without either it saves what the user typed in the app's editor and did not save, which is theirs alone: only the app's window and a plugin's view of the file's own File tab do that");
  }
  const tell = (a.tell ?? "").trim();
  if (a.saved === "true") return Promise.resolve(tellSaved(world, files, path, real, tell));
  const t = files.unsaved.get(real);
  if (!t) throw new CommandError("unavailable", `${path} has no unsaved text: it was saved or dropped since, or Code Foundry restarted. Nothing was written`, true, { why: "changed" });
  let etag = (a.etag ?? "").trim(), create = a.create === "true";
  if (etag && create) throw new CommandError("invalid", "an etag names the file that is there, and create says that none is: pass one of the two");
  if (!etag && !create) [etag, create] = [t.base, t.base === ""];
  // Looked at before the write: a request that comes while it runs is not answered by it.
  const asks = fileAsks(world, files, real);
  let out: ReturnType<MockFiles["writeFile"]>;
  try {
    out = files.writeFile({ baseDir: "", path, contents: new TextEncoder().encode(t.text), size: 0n, modifiedAt: 0n, force: false, create, etag, anywhere: true });
  } catch (err) {
    throw exportError(err);
  }
  const at = out.resolvedPath ?? path;
  if (out.conflict) throw new CommandError("unavailable", saveConflict(create, at, out), true, { why: "changed" });
  const size = Number(out.size ?? 0n);
  const held = files.unsaved.saved(real, t.etag, out.etag ?? "");
  const res = {
    message: `saved ${at} (${byteSize(size)})${held ? "; newer unsaved text came in meanwhile, and is held" : ""}`,
    resultJson: JSON.stringify({ path: at, etag: out.etag ?? "", size, created: create, unsaved: held }),
  };
  return Promise.resolve(answerAsks(world, res, asks, tell, out.etag ?? ""));
}

/** tellSaved: file.write --saved writes nothing, and tells the request's thread while the file is still what the user's save left. */
function tellSaved(world: World, files: MockFiles, path: string, real: string, tell: string) {
  if (!tell) throw new CommandError("invalid", "goes with tell, the request whose thread is told");
  const asks = fileAsks(world, files, real);
  const saved = asks.find((k) => k.id === tell)?.saved ?? "";
  let now: ReturnType<MockFiles["lookupWrite"]>;
  try {
    now = files.lookupWrite("", path);
  } catch (err) {
    throw exportError(err);
  }
  const etag = now.notFound ? "" : (files.readFile("", path, 0n).etag ?? "");
  if (!saved || !etag || etag !== saved) throw new CommandError("unavailable", `${path} is not as the user's save left it, so nothing was told`, true, { why: "changed" });
  const res = { message: `${now.path} is saved (${byteSize(now.size)})`, resultJson: JSON.stringify({ path: now.path, etag, size: now.size, created: false, unsaved: false }) };
  return answerAsks(world, res, asks, tell, etag);
}

/** ViewSaveAs: the ShowView that has the window in front show the save dialog of file.write --save-as. */
const VIEW_SAVE_AS = "file.save-as";

/** saveAs: file.write --save-as. The window in front shows the Mac's save dialog, and what the caller passed is written where the user picked (commands_file_save_as.go). */
async function saveAs(world: World, ctx: UiContext | undefined, a: Record<string, string>) {
  if (askingThread(ctx)) {
    throw new ConnectError("save-as puts the Mac's save dialog in front of the user, which a thread does not do: write to a path that you name, or ask the user in your reply where it should go", Code.PermissionDenied);
  }
  if (givenArg(ctx, "etag") || a.create === "true") throw new CommandError("invalid", "the user decides in the save dialog whether a file that is there is replaced: pass no etag and no create with it");
  if (!givenArg(ctx, "text") && !blankArg(ctx, "text") && !givenArg(ctx, "contents") && !blankArg(ctx, "contents")) throw new CommandError("invalid", "save-as writes what you pass: --text, or --contents in base64 for bytes");
  const contents = writeContents(ctx, a);
  const suggested = a.path ?? "";
  const cut = suggested.lastIndexOf("/");
  const params = { folder: cut > 0 ? suggested.slice(0, cut) : "/", name: suggested.slice(cut + 1) };
  const notShown = (why: string) => new CommandError("unavailable", why, true, { why: "unavailable" });
  let ans: SaveDialogAnswer;
  try {
    ans = await world.saveDialogs.ask((id, window) => {
      world.emit({ intent: { case: "showView", value: { name: VIEW_SAVE_AS, params: { ...params, id, window } } } });
    }, callSignal(ctx));
  } catch (err) {
    if (!(err instanceof SaveDialogEnded)) throw err;
    switch (err.why) {
      case "no-window":
        throw notShown("no app window is open to show the save dialog, so nothing was written: open the app (code-foundry app open), or write to a path that you name");
      case "busy":
        throw new CommandError("unavailable", "the window in front shows a save dialog already, which the user answers first: nothing was written", true, { why: "too-many" });
      case "gone":
        throw notShown("the window closed before a place was picked: nothing was written");
      case "timeout":
        throw new CommandError("unavailable", "no place was picked in time (10m0s): nothing was written", true, { why: "timeout" });
      case "cancelled":
        throw new ConnectError("context canceled", Code.Canceled);
    }
  }
  if ("noDialog" in ans) throw notShown("the window in front is a browser, which has no save dialog of the Mac's, so nothing was written: open the app (code-foundry app open), or write to a path that you name");
  if ("failed" in ans) throw new CommandError("unavailable", "the app's window could not show the save dialog, so nothing was written", true);
  if ("cancelled" in ans) return { message: "the user cancelled the save dialog: nothing was written", resultJson: JSON.stringify({ path: "", etag: "", size: 0, created: false, unsaved: false, cancelled: true }) };
  const files = disk(world);
  const created = files.kindAt(ans.path) !== "file";
  let out: ReturnType<MockFiles["writeFile"]>;
  try {
    // The dialog asked the user before it replaced: whatever is there is replaced.
    out = files.writeFile({ baseDir: "", path: ans.path, contents, size: 0n, modifiedAt: 0n, force: true, create: false, etag: "", anywhere: true });
  } catch (err) {
    throw exportError(err);
  }
  const at = out.resolvedPath ?? ans.path;
  if (out.conflict) throw new CommandError("unavailable", `${at} changed while it was written, so nothing was written`, true, { why: "changed" });
  const size = Number(out.size ?? 0n);
  const held = files.unsaved.has(files.realOf(at));
  return {
    message: `saved ${at} (${byteSize(size)}), where the user picked${held ? "; the user has unsaved text of it in the app, which they now see as changed on disk" : ""}`,
    resultJson: JSON.stringify({ path: at, etag: out.etag ?? "", size, created, unsaved: held }),
  };
}

/** file.picked: the window's answer to the save dialog that file.write --save-as had it show. */
function pickedCommand(world: World): CommandEntry {
  return verb("file.picked", {
    run: (_ctx, a) => {
      let ans: SaveDialogAnswer;
      switch (a.answer) {
        case "picked":
          if (!a.path) throw new CommandError("invalid", "picked needs the place that the user picked");
          ans = { path: a.path };
          break;
        case "cancelled":
          ans = { cancelled: true };
          break;
        case "no-dialog":
          ans = { noDialog: true };
          break;
        default:
          ans = { failed: true };
      }
      if (!world.saveDialogs.answered(a.dialog ?? "", a.window ?? "", ans)) {
        throw new CommandError("unavailable", "no save dialog waits for that answer: it ended, so nothing is written there");
      }
      return Promise.resolve({ message: "", resultJson: "{}" });
    },
  });
}

/** file.write: anywhere but Code Foundry's own data, a file that is there only by its etag; asks nobody. */
function writeCommand(world: World): CommandEntry {
  return verb("file.write", {
    run: (ctx, a) => {
      if (a["save-as"] === "true") return saveAs(world, ctx, a);
      if (!givenArg(ctx, "text") && !blankArg(ctx, "text") && !givenArg(ctx, "contents") && !blankArg(ctx, "contents")) return saveUnsaved(world, ctx, a);
      const contents = writeContents(ctx, a);
      const path = a.path ?? "", etag = (a.etag ?? "").trim(), create = a.create === "true";
      if (etag && create) throw new CommandError("invalid", "an etag names the file that is there, and create says that none is: pass one of the two");
      let out: ReturnType<MockFiles["writeFile"]>;
      try {
        // Without an etag nothing that is there is replaced, as with create.
        out = disk(world).writeFile({ baseDir: "", path, contents, size: 0n, modifiedAt: 0n, force: false, create: !etag, etag, anywhere: true });
      } catch (err) {
        throw exportError(err);
      }
      const at = out.resolvedPath ?? path;
      if (out.conflict) throw new CommandError("unavailable", writeConflict(etag, create, at, out), true, { why: "changed" });
      const size = Number(out.size ?? 0n);
      const held = disk(world).unsaved.has(disk(world).realOf(path));
      return Promise.resolve({
        message: `${etag ? "replaced" : "made"} ${at} (${byteSize(size)})${held ? "; the user has unsaved text of it in the app, which they now see as changed on disk" : ""}`,
        resultJson: JSON.stringify({ path: at, etag: out.etag ?? "", size, created: !etag, unsaved: held }),
      });
    },
  });
}

/** mayHoldText: the window, and a plugin's view of the File tab of the file whose links lead to real. */
const mayHoldText = (ctx: UiContext | undefined, real: string) => fromWindow(ctx) || viewOf(ctx, real);

/** notTheirs: a caller who may not touch the user's unsaved text of path. A view that names another file than its tab's hears which is its own. */
function notTheirs(ctx: UiContext | undefined, what: string, path: string): Error {
  const whose = "what the user typed in the app's editor and did not save, which is theirs alone";
  const own = viewFile(ctx);
  if (viewOf(ctx, own)) return new CommandError("invalid", `${what} ${whose}: a view does it only for the file of its own File tab, ${tildePath(own)}, and not for ${tildePath(path)}`);
  return new ConnectError(`${what} ${whose}: only the app's window and a plugin's view of the file's own File tab do`, Code.PermissionDenied);
}

/** sameText: the file at `real` is the version `base` and holds `text`. */
function sameText(files: MockFiles, real: string, base: string, text: string): boolean {
  if (files.kindAt(real) !== "file") return false;
  const data = files.bytesAt(real), want = new TextEncoder().encode(text);
  return files.readFile("", real, 0n).etag === base && data?.length === want.length && data.every((b, i) => b === want[i]);
}

/** file.edit, file.discard and file.unsaved (commands_file_unsaved.go): the user's unsaved text, which only the window and a plugin's view of the file's own File tab hand in, read, save and drop. */
function unsavedCommands(world: World): CommandEntry[] {
  return [
    verb("file.edit", {
      run: (ctx, a) => {
        const files = disk(world);
        const path = a.path ?? "", text = a.text ?? "", real = files.realOf(path);
        if (!mayHoldText(ctx, real)) throw notTheirs(ctx, "file.edit holds", path);
        const etag = (a.etag ?? "").trim(), behind = () => new CommandError("unavailable", `newer unsaved text of ${path} is held, from another tab or window: this text was not taken`, true, { why: "changed" });
        // The text of the version it was typed over, which the file still is, holds nothing (sameText).
        const over = files.unsaved.over(real, etag);
        if (over !== "behind" && over.base !== "" && sameText(files, real, over.base, text)) {
          if (files.unsaved.unchanged(real, etag) === "behind") throw behind();
          return Promise.resolve({ message: `${path} has no unsaved text: this text is the file's`, resultJson: JSON.stringify({ path: real, etag: over.base }) });
        }
        const t = files.unsaved.edit(real, path, text, etag);
        if (t === "behind") throw behind();
        if (t === "large") throw new CommandError("invalid", `is ${byteSize(Buffer.byteLength(text))}, more than the ${byteSize(MAX_TEXT)} the editor takes`);
        if (t === "full") throw new ConnectError(`unsaved text already takes ${byteSize(MAX_TOTAL)}, the most Code Foundry keeps: save or discard another file's to make room`, Code.ResourceExhausted);
        return Promise.resolve({ message: `holding the unsaved text of ${path}`, resultJson: JSON.stringify({ path: t.path, etag: t.etag }) });
      },
    }),
    verb("file.discard", {
      run: (ctx, a) => {
        const files = disk(world);
        const path = a.path ?? "", real = files.realOf(path);
        if (!mayHoldText(ctx, real)) throw notTheirs(ctx, "file.discard drops", path);
        const ok = files.unsaved.discard(real, (a.etag ?? "").trim());
        if (ok === "behind") throw new CommandError("unavailable", `newer unsaved text of ${path} was handed in since, from another tab or window: nothing was dropped`, true, { why: "changed" });
        return Promise.resolve({ message: ok ? `dropped the unsaved text of ${path}` : `${path} has no unsaved text`, resultJson: JSON.stringify({ path: real, discarded: ok }) });
      },
    }),
    verb("file.unsaved", {
      run: (_ctx, a) => {
        const files = disk(world);
        const entry = (t: { path: string; asked: string; etag: string; base: string; text: string }, text: boolean) => ({ path: t.path, asked: t.asked, etag: t.etag, ...(t.base && { base: t.base }), size: Buffer.byteLength(t.text), ...(text && { text: t.text }) });
        if (a.path) {
          const t = files.unsaved.get(files.realOf(a.path));
          const out = t ? [entry(t, true)] : [];
          return Promise.resolve({ message: `${String(out.length)} file`, resultJson: JSON.stringify({ files: out }) });
        }
        const out = files.unsaved.list().map((t) => entry(t, false));
        return Promise.resolve({ message: `${String(out.length)} files`, resultJson: JSON.stringify({ files: out }) });
      },
    }),
  ];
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
  // where: the workspace's folder when one is active without a worktree.
  const where = (worktree: string, workspace: string) => (c: UiContext | undefined) => (!c?.activeWorktreePath && c?.activeWorkspaceId ? workspace : worktree);
  return verb("file.open-in", {
    dynamicTitle: where("", "Open Workspace in Editor"),
    rows: { [`file.open-in --app ${FINDER}`]: { dynamicTitle: where("", "Open Workspace in Finder") } },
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
  writeCommand(world),
  pickedCommand(world),
  ...unsavedCommands(world),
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

