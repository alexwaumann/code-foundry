/**
 * PageService and the page.* commands (docs/notes/page-ownership-daemon.md), as the GUI half
 * reads them (docs/notes/page-ownership-gui.md, page-storage-per-file.md): who owns each page
 * file and whether it is trusted, with every page's storage and fetch.
 *
 * Every thread that showed the file (an html item in its log: view.inline, a scripted thread's
 * card) or opened it with view.open.page owns it, and the thread whose pages directory
 * (~/.code-foundry/pages/<id>/) holds it; that thread first, then by when each first showed
 * it. A page a thread wrote or that lies in its pages directory is trusted as it is made, one a
 * thread only showed is not. A page's storage is its file's, whichever thread it acts for. Tests
 * script the rest with POST /__mock/page (mock/server.ts): an owner (`owner=s-1&how=written`,
 * `at=<ms>` when it first did; `owner=` forgets the recorded ones), a page made in Code Foundry
 * (`artifact=<id>`), the user's trust (`trusted=true|false`), a saved key (`key=<name>`, with
 * `service=<origin>`), a file that is no page (`unavailable=<reason>`).
 * Paths are resolved through the mock's links (POST /__mock/fs/link), as the daemon follows
 * symlinks. Trust is enforced here as there: storage, fetch and a command naming a page
 * (UiContext.page_path) that is not trusted are refused whatever the GUI sends. A new
 * owner or decision is published on the page source (docs/notes/page-access-live.md); world.ts
 * publishes a removed thread there too.
 */
import { createHash } from "node:crypto";
import { Code, ConnectError } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { create } from "@bufbuild/protobuf";
import { PageAccessSchema, PageCheckProblemSchema, PageOwnerSource, type CheckPageResponseSchema, type PageEventSchema } from "../src/gen/codefoundry/v1/page_pb";
import { HOME } from "./filesystem";
import { cleanAbs, guarded } from "./fsRules";
import { CommandError } from "./errors";
import { otherContract, refusedSelfContained } from "./pageChecks";
import { pageCheckError, type MockShots } from "./shots";

type PageAccessInit = MessageInitShape<typeof PageAccessSchema>;
type PageEventInit = MessageInitShape<typeof PageEventSchema>;

/** The pages root: each thread's pages directory is under it, the welcome page directly in it. */
export const PAGES_ROOT = `${HOME}/.code-foundry/pages`;

/** Where the daemon places the first-run welcome page (internal/skills welcome.go), which it trusts at every start. */
export const WELCOME_PAGE = `${PAGES_ROOT}/welcome.html`;

/** What the mock needs from the rest of the world. */
export interface PageWorld {
  bytesAt: (path: string) => Uint8Array | undefined;
  /** The path as the daemon resolves it (links followed). */
  resolve: (path: string) => string;
  /** What is at the path: a file, a folder, or nothing (undefined). */
  kindAt: (path: string) => "file" | "dir" | undefined;
  /** Every thread whose log showed the file, and when it first did (ms). */
  shownBy: (abs: string) => { threadId: string; at: number }[];
  threadExists: (id: string) => boolean;
}

type How = "shown" | "written";

const MAX = 256 << 10;
/** page.MaxArtifactDocument. */
const MAX_DOCUMENT = 16 << 20;
/** page.ErrUnverifiedArtifact. */
const NOT_TRUSTED = "this page is not trusted, or it changed since it was opened";
/** page.ErrStaleTrust. */
const STALE_TRUST = "the page's trust or saved keys changed, review them again";
/** pagestorage.KeyMax: a key's most bytes. */
const KEY_MAX = 1024;

interface TrustRecord {
  id: string;
  /** The user's own trust, not a thread's page. */
  manual?: boolean;
  suspended?: boolean;
  /** The user said that the page works although it is from before the bridge of today. */
  updateDismissed?: boolean;
  binding: string;
  revision: string;
  /** Each saved key's one service, "" for a key with none. */
  credentials: Record<string, string>;
}

const digest = (...parts: (string | Uint8Array)[]) => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p).update("\0");
  return h.digest("hex");
};

/** The trust in a page an agent or the app itself created (page.Store.recordCreation). */
const created = (id: string): TrustRecord => ({ id, binding: crypto.randomUUID(), revision: crypto.randomUUID(), credentials: {} });

export class MockPages {
  world: PageWorld | null = null;
  /** Owners recorded by view.open.page and scripted by tests, per page and thread, with when each first did (ms). */
  private owners = new Map<string, Map<string, { how: How; at: number }>>();
  /** The trust in each path (artifactRecord): no edit, replacement or deletion touches it. */
  private artifacts = new Map<string, TrustRecord>([[WELCOME_PAGE, created("welcome")]]);
  private unavailable = new Map<string, string>();
  private storage = new Map<string, Record<string, string>>();
  /** The EventService page source (world.ts sets it). */
  publish: (e: PageEventInit) => void = () => undefined;

  reset(): void {
    this.owners.clear();
    this.artifacts = new Map([[WELCOME_PAGE, created("welcome")]]);
    this.unavailable.clear();
    this.storage.clear();
  }

  /**
   * The page's path resolved (page.Store.Resolve), or why it is no page: in the store's order,
   * a relative path, nothing there, not .html or .htm (after links), a protected folder,
   * outside home and the pages root, not a file. Its messages name the path as given; `~/`
   * is expanded first (ExpandPagePath), as the RPCs and the page.* verbs do.
   */
  private resolved(given: string): string {
    const path = given === "~" ? HOME : given.startsWith("~/") ? HOME + given.slice(1) : given;
    if (path === "" || !path.startsWith("/")) throw new ConnectError(`invalid argument: ${JSON.stringify(path)} is not an absolute path`, Code.InvalidArgument);
    const abs = cleanAbs(path);
    const why = this.unavailable.get(abs);
    if (why !== undefined) throw new ConnectError(`invalid argument: ${why}`, Code.InvalidArgument);
    const kind = this.world?.kindAt(abs);
    if (!kind) throw new ConnectError(`not found: no file at ${abs}`, Code.NotFound);
    const real = this.world?.resolve(abs) ?? abs;
    if (!/\.html?$/i.test(real)) throw new ConnectError(`invalid argument: ${abs} is not an .html or .htm file`, Code.InvalidArgument);
    if (guarded(abs) || guarded(real)) throw new ConnectError(`guarded: ${abs} is in a protected folder (Code Foundry's own data, credentials or ~/Library)`, Code.PermissionDenied);
    const inside = (root: string) => real.startsWith(`${root}/`);
    if (!inside(HOME) && !inside(PAGES_ROOT)) throw new ConnectError(`invalid argument: ${abs} is outside your home directory`, Code.InvalidArgument);
    if (kind !== "file") throw new ConnectError(`invalid argument: ${abs} is not a file`, Code.InvalidArgument);
    return real;
  }

  /** The thread whose pages directory holds the resolved page, "" for none or a removed one. */
  private pagesThread(abs: string): string {
    const dir = abs.startsWith(`${PAGES_ROOT}/`) ? /^([^/]+)\//.exec(abs.slice(PAGES_ROOT.length + 1))?.[1] : undefined;
    return dir && (this.world?.threadExists(dir) ?? true) ? dir : "";
  }

  /** Every thread that owns the resolved page and how: its pages directory's thread first, then by when each first showed or wrote it. */
  private ownersOf(abs: string): { thread: string; how: How | "pages-directory" }[] {
    const exists = (id: string) => this.world?.threadExists(id) ?? true;
    const claims = new Map<string, { how: How; at: number }>();
    for (const s of this.world?.shownBy(abs) ?? []) claims.set(s.threadId, { how: "shown", at: s.at });
    for (const [thread, c] of this.owners.get(abs) ?? []) {
      const was = claims.get(thread);
      claims.set(thread, { how: c.how, at: Math.min(was?.at ?? c.at, c.at) });
    }
    const out = [...claims]
      .filter(([thread]) => exists(thread))
      .sort(([a, x], [b, y]) => x.at - y.at || a.localeCompare(b))
      .map(([thread, c]): { thread: string; how: How | "pages-directory" } => ({ thread, how: c.how }));
    const dir = this.pagesThread(abs);
    if (dir) {
      const i = out.findIndex((o) => o.thread === dir);
      const first = i >= 0 ? out.splice(i, 1)[0] : { thread: dir, how: "pages-directory" as const };
      if (first) out.unshift(first);
    }
    return out;
  }

  // page.Store.record: a page in a thread's own pages directory needs none, its place says it.
  // One a thread wrote before there were records is trusted by that (olderTrust).
  private record(abs: string): TrustRecord | undefined {
    const kept = this.artifacts.get(abs);
    if (kept || (!this.pagesThread(abs) && !this.ownersOf(abs).some((o) => o.how === "written"))) return kept;
    return { id: digest("page", abs), binding: "", revision: digest("revision", abs), credentials: {} };
  }

  /**
   * page.Store.TakesSelfContained: the page may be a self-contained one, since it was there before
   * no new ones were taken: something was decided of it, or a thread showed or wrote it. A page a
   * test scripts counts as such a one; the mock makes none by a thread's Write.
   */
  takesSelfContained(path: string): boolean {
    const abs = this.resolved(path);
    return this.artifacts.has(abs) || this.ownersOf(abs).some((o) => o.how !== "pages-directory");
  }

  /** ViewDeps.refuseSelfContained: a new self-contained page is refused; what cannot be read is left to the verb. */
  refuseSelfContained(base: string, path: string): void {
    const abs = cleanAbs(path.startsWith("/") ? path : `${base}/${path}`);
    let why: string;
    try {
      why = refusedSelfContained(abs, new TextDecoder().decode(this.world?.bytesAt(this.resolved(abs))), this.takesSelfContained(abs));
    } catch {
      return;
    }
    if (why) throw new CommandError("invalid", why);
  }

  /** A trusted page with the bytes its file has now (page.Store.edition). The document ID binds a view to them. */
  private artifactAt(abs: string) {
    const doc = this.record(abs);
    if (!doc || doc.suspended) return undefined;
    const bytes = this.world?.bytesAt(abs);
    const served = bytes && bytes.length <= MAX_DOCUMENT ? bytes : undefined;
    return { ...doc, bytes: served, documentId: served ? digest("document", doc.id, doc.binding, served) : "" };
  }

  private trustInfo(abs: string): Pick<PageAccessInit, "trusted" | "trustedByUser" | "trustRevision" | "trustHistory" | "updateDismissed"> {
    const doc = this.record(abs);
    if (doc && !doc.suspended) return { trusted: true, trustedByUser: !!doc.manual, trustRevision: doc.revision, updateDismissed: !!doc.updateDismissed };
    const bytes = this.world?.bytesAt(abs);
    if (!bytes || bytes.length > MAX_DOCUMENT) return {};
    // trustToken: the path and the decision it would replace, not the bytes.
    return { trustRevision: digest(abs, doc?.revision ?? ""), trustHistory: doc && Object.keys(doc.credentials).length ? "restore" : "" };
  }

  /** page.trust.set (page.Store.SetTrust). */
  setTrust(args: Record<string, string>): PageAccessInit {
    const { action } = args;
    if (!args.revision || (action !== "trust" && action !== "untrust")) {
      throw new ConnectError("invalid argument: a trust decision is trust or untrust, with the page's revision", Code.InvalidArgument);
    }
    const abs = this.resolved(args.path ?? "");
    const a = this.accessOf(abs);
    if (a.trustRevision !== args.revision || !!a.trusted === (action === "trust")) throw new ConnectError(STALE_TRUST, Code.Aborted);
    this.decide(abs, action === "trust");
    this.publish({ paths: [abs] });
    return this.accessOf(abs);
  }

  /** page.update.dismiss (page.Store.DismissUpdate). */
  dismissUpdate(path: string): void {
    const abs = this.allowed(path);
    const doc = this.record(abs);
    if (doc) this.artifacts.set(abs, { ...doc, updateDismissed: true });
    this.publish({ paths: [abs] });
  }

  private decide(abs: string, trust: boolean): void {
    const doc: TrustRecord = this.record(abs) ?? { id: crypto.randomUUID(), manual: true, binding: "", revision: "", credentials: {} };
    if (trust) doc.binding = crypto.randomUUID();
    this.artifacts.set(abs, { ...doc, suspended: !trust, revision: crypto.randomUUID() });
  }

  /** The names of a trusted page's saved keys, with their services (page.get). */
  credentials(path: string): { key: string; service?: string }[] {
    const doc = this.record(this.resolved(path));
    if (!doc || doc.suspended) return [];
    return Object.entries(doc.credentials).sort(([a], [b]) => a.localeCompare(b)).map(([key, service]) => ({ key, ...(service && { service }) }));
  }

  /** PageService.ArtifactCredential: whether a key is saved, or its removal. Entering one needs the app's secure field. */
  credential(q: { path: string; artifactId: string; documentId: string; key: string; revision: string; remove: boolean }): { saved: boolean; revision: string; serviceOrigin: string } {
    const { page } = this.getPage(q.path, q.documentId);
    const abs = page.path ?? "";
    const doc = this.record(abs);
    if (!doc || doc.suspended || doc.id !== q.artifactId) throw new ConnectError("refused", Code.PermissionDenied);
    if (q.remove) {
      if (q.revision !== doc.revision || !Object.hasOwn(doc.credentials, q.key)) throw new ConnectError(STALE_TRUST, Code.FailedPrecondition);
      const credentials = Object.fromEntries(Object.entries(doc.credentials).filter(([key]) => key !== q.key));
      this.artifacts.set(abs, { ...doc, credentials, revision: crypto.randomUUID() });
      this.publish({ paths: [abs] });
    }
    const now = this.record(abs);
    return { saved: Object.hasOwn(now?.credentials ?? {}, q.key), revision: now?.revision ?? "", serviceOrigin: now?.credentials[q.key] ?? "" };
  }

  /** PageAccess for a resolved page. */
  private accessOf(abs: string): PageAccessInit {
    const doc = this.artifactAt(abs);
    const owners = this.ownersOf(abs);
    const sourceOf = (how: string) => (how === "shown" ? PageOwnerSource.SHOWN : how === "written" ? PageOwnerSource.WRITTEN : PageOwnerSource.PAGES_DIRECTORY);
    const first = owners[0];
    return {
      path: abs,
      ...this.trustInfo(abs),
      artifactId: doc?.id ?? "",
      documentId: doc?.documentId ?? "",
      artifactSdk: !!doc?.bytes && /^[ \t\r\n]*<!-- cf:artifact(?: v1)? -->/.test(new TextDecoder().decode(doc.bytes)),
      ownerThread: first?.thread ?? "",
      ownerSource: first ? sourceOf(first.how) : PageOwnerSource.UNSPECIFIED,
      owners: owners.map((o) => ({ threadId: o.thread, source: sourceOf(o.how) })),
    };
  }

  /** PreviewFileResponse.page: never an error; a file that is no page says why. */
  previewPage(abs: string): PageAccessInit {
    try {
      return this.accessOf(this.resolved(abs));
    } catch (err) {
      // UnavailablePage: the reason without the store's sentinel.
      const reason = (err instanceof ConnectError ? err.rawMessage : String(err)).replace(/^(invalid argument|not found|guarded): /, "");
      return { unavailableReason: reason };
    }
  }

  getPage(path: string, documentId = ""): { page: PageAccessInit; artifactHtml?: Uint8Array } {
    const abs = this.resolved(path);
    const page = this.accessOf(abs);
    if (!documentId) return { page };
    const doc = this.artifactAt(abs);
    if (doc && !doc.bytes) throw new ConnectError("verified artifact document exceeds 16 MiB", Code.ResourceExhausted);
    if (!doc?.bytes || doc.documentId !== documentId) throw new ConnectError(NOT_TRUSTED, Code.FailedPrecondition);
    return { page, artifactHtml: doc.bytes.slice() };
  }

  /** page.Store.Allow: the resolved path of a trusted page, whichever thread owns it. */
  private allowed(path: string): string {
    const abs = this.resolved(path);
    const doc = this.record(abs);
    if (!doc || doc.suspended) throw new ConnectError(`refused: ${abs} is not trusted to use Code Foundry`, Code.PermissionDenied);
    return abs;
  }

  pageStorage(path: string): { values: Record<string, string> } {
    return { values: { ...this.storage.get(this.allowed(path)) } };
  }

  setPageStorage(path: string, key: string, value: string | undefined): { values: Record<string, string> } {
    // pagestorage.Check runs before the page's trust is looked at.
    const bad = (msg: string) => new ConnectError(`invalid argument: invalid page storage: ${msg}`, Code.InvalidArgument);
    if (key === "") throw bad("page storage needs a key");
    if (Buffer.byteLength(key, "utf8") > KEY_MAX) throw bad(`page storage keys are at most ${String(KEY_MAX)} bytes`);
    if (value !== undefined) {
      try {
        JSON.parse(value);
      } catch {
        throw bad(`page storage value for ${JSON.stringify(key)} is not JSON`);
      }
    }
    const abs = this.allowed(path);
    // What the file holds: each value as json.Marshal wrote it (compact, HTML escaped).
    let stored = { ...this.storage.get(abs) };
    const before = stored[key];
    if (value === undefined) {
      if (before === undefined) return { values: stored };
      stored = Object.fromEntries(Object.entries(stored).filter(([k]) => k !== key));
    } else {
      stored[key] = goCompact(value);
      // The file's bytes as pagestorage.Set writes them: the keys in order, each value compact.
      const bytes = 2 + Object.entries(stored).reduce((n, [k, v], i) => n + (i > 0 ? 1 : 0) + Buffer.byteLength(JSON.stringify(k), "utf8") + 1 + Buffer.byteLength(v, "utf8"), 0);
      if (bytes > MAX) throw new ConnectError("page storage is full (256 KiB per page); remove something first", Code.ResourceExhausted);
    }
    this.storage.set(abs, stored);
    // As the daemon's page.StorageChanged: every client's copies of the page read it again.
    // A write answers with the value as given; a read, with what the file holds.
    if (value === undefined || before !== value) this.publish({ storagePaths: [abs] });
    return { values: value === undefined ? { ...stored } : { ...stored, [key]: value } };
  }

  /**
   * Throws unless a command from the page at `path` (UiContext.page_path) may run, as the
   * daemon's Invoke: PermissionDenied with the page's access as a detail for a page that is
   * not trusted.
   */
  checkInvoke(path: string): void {
    if (!path) return;
    try {
      this.allowed(path);
    } catch (err) {
      if (!(err instanceof ConnectError) || err.code !== Code.PermissionDenied || !err.rawMessage.startsWith("refused")) throw err;
      const access = create(PageAccessSchema, this.getPage(path).page);
      throw new ConnectError(err.rawMessage, Code.PermissionDenied, undefined, [{ desc: PageAccessSchema, value: access }]);
    }
  }

  /** Throws unless the page may fetch (PageService.ProxyFetch's trust errors). */
  checkFetch({ path, artifactId, documentId }: { path: string; artifactId: string; documentId: string }): void {
    if (!documentId) {
      this.allowed(path);
      return;
    }
    const { page } = this.getPage(path, documentId);
    if (!page.artifactSdk || page.artifactId !== artifactId) throw new ConnectError("refused", Code.PermissionDenied);
  }

  /** view.open.page from a thread: it showed the page. */
  shown(path: string, thread: string): void {
    try {
      const abs = this.resolved(path);
      const had = this.ownersOf(abs).some((o) => o.thread === thread);
      const recorded = this.owners.get(abs) ?? new Map<string, { how: How; at: number }>();
      recorded.set(thread, { how: "shown", at: recorded.get(thread)?.at ?? Date.now() });
      this.owners.set(abs, recorded);
      if (!had) this.publish({ paths: [abs] });
    } catch {
      // Not a page: nothing to record, as the daemon.
    }
  }

  /** POST /__mock/page scripts one page's identity, trust, saved key, owner or unavailability. */
  script(path: string, q: { artifact?: string | null; owner?: string | null; how?: string | null; at?: string | null; trusted?: string | null; key?: string | null; service?: string | null; unavailable?: string | null }): PageAccessInit {
    const abs = path.startsWith("~/") ? HOME + path.slice(1) : path;
    if (q.unavailable != null) {
      this.unavailable.set(abs, q.unavailable);
      return this.previewPage(abs);
    }
    this.unavailable.delete(abs);
    const real = this.world?.resolve(abs) ?? abs;
    if (q.artifact === "") this.artifacts.delete(real);
    else if (q.artifact) {
      if (this.artifacts.get(real)?.id !== q.artifact) this.artifacts.set(real, created(q.artifact));
    }
    if (q.owner === "") this.owners.delete(real);
    else if (q.owner) {
      const recorded = this.owners.get(real) ?? new Map<string, { how: How; at: number }>();
      recorded.set(q.owner, { how: q.how === "written" ? "written" : "shown", at: q.at ? Number(q.at) : (recorded.get(q.owner)?.at ?? Date.now()) });
      this.owners.set(real, recorded);
    }
    if (q.trusted) this.decide(real, q.trusted === "true");
    const doc = this.record(real);
    if (q.key && doc) this.artifacts.set(real, { ...doc, credentials: { ...doc.credentials, [q.key]: q.service ?? "" } });
    this.publish({ paths: [real] });
    return this.previewPage(abs);
  }

  /**
   * PageService.CheckPage (internal/api page_check.go): the bounds, the page, the thread it
   * acts for (checkThread); then the app's host renders it, through the shot broker's
   * capturer (UiService.WatchShots), and answers with its report.
   */
  async checkPage(shots: MockShots, req: { path: string; threadId?: string; width?: number; settleMs?: number; png?: boolean }, signal?: AbortSignal): Promise<MessageInitShape<typeof CheckPageResponseSchema>> {
    const width = req.width || PAGE_CHECK_WIDTH;
    if (width < 280 || width > 1600) throw new ConnectError(`width ${String(width)} is out of bounds (280 to 1600)`, Code.InvalidArgument);
    const settleMs = req.settleMs || PAGE_CHECK_SETTLE_MS;
    if (settleMs < 0 || settleMs > 10_000) throw new ConnectError(`settle ${goDuration(settleMs)} is out of bounds (up to 10s)`, Code.InvalidArgument);
    const abs = this.resolved(req.path);
    // checkThread: the asking thread when it owns the page, else its first owner; "" for none.
    const owners = this.ownersOf(abs);
    if (!this.accessOf(abs).trusted) throw new ConnectError(`${abs} is not trusted, so it would run without Code Foundry; the user can trust it in the app`, Code.FailedPrecondition);
    const thread = (owners.find((o) => o.thread === req.threadId) ?? owners[0])?.thread ?? "";
    let res;
    try {
      res = await shots.shoot({ width, height: PAGE_CHECK_HEIGHT, page: { path: abs, threadId: thread, settleMs, png: req.png ?? false } }, signal);
    } catch (err) {
      throw pageCheckError(err, NO_WINDOW);
    }
    // otherContract: what the page's own file has of another one, for which the render shows no sign.
    const earlier = otherContract(new TextDecoder().decode(this.world?.bytesAt(abs) ?? new Uint8Array()), this.takesSelfContained(abs));
    return { ...(res.pageReport ? { report: { ...res.pageReport, problems: [...res.pageReport.problems, ...earlier.map((p) => create(PageCheckProblemSchema, p))] } } : {}), png: res.png, width, threadId: thread, path: abs };
  }
}

/** api.PageCheckWidth, PageCheckHeight, PageCheckSettle, ErrNoWindow. */
const PAGE_CHECK_WIDTH = 720;
const PAGE_CHECK_HEIGHT = 2400;
const PAGE_CHECK_SETTLE_MS = 5000;
const NO_WINDOW = "no Code Foundry window is open to render the page, so nothing was checked (open the app: code-foundry gui)";

/**
 * A valid JSON text as encoding/json writes a json.RawMessage: no white space outside strings,
 * and <, >, &, U+2028 and U+2029 inside them escaped.
 */
export function goCompact(raw: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charAt(i);
    if (inString) {
      if (c === "\\") {
        out += c + raw.charAt(i + 1);
        i++;
        continue;
      }
      if (c === '"') inString = false;
      const esc: Record<string, string> = { "<": "\\u003c", ">": "\\u003e", "&": "\\u0026", "\u2028": "\\u2028", "\u2029": "\\u2029" };
      out += esc[c] ?? c;
      continue;
    }
    if (c === '"') inString = true;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") continue;
    out += c;
  }
  return out;
}

/** time.Duration.String of a whole number of milliseconds. */
function goDuration(ms: number): string {
  if (ms === 0) return "0s";
  const sign = ms < 0 ? "-" : "";
  const abs = Math.abs(ms);
  if (abs < 1000) return `${sign}${String(abs)}ms`;
  const h = Math.floor(abs / 3_600_000);
  const m = Math.floor((abs % 3_600_000) / 60_000);
  const sec = (abs % 60_000) / 1000;
  return `${sign}${h ? `${String(h)}h` : ""}${h || m ? `${String(m)}m` : ""}${String(sec)}s`;
}
