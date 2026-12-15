/**
 * PageService and the page.* commands (docs/notes/page-ownership-daemon.md), as the GUI half
 * reads them (docs/notes/page-ownership-gui.md, page-storage-per-file.md): who owns each page
 * file and the user's answer for a page no thread owns, with every page's storage and fetch.
 *
 * Every thread that showed the file (an html item in its log: view.inline, a scripted thread's
 * card) or opened it with view.open.page owns it, and the thread whose pages directory
 * (~/.code-foundry/pages/<id>/) holds it; that thread first, then by when each first showed
 * it. A page's storage is its file's, whichever thread it acts for. Tests script the rest with
 * POST /__mock/page (mock/server.ts): an owner (`owner=s-1&how=written`, `at=<ms>` when it first
 * did; `owner=` forgets the recorded ones), an answer (`consent=allowed|refused|not-asked`), a file that is no page
 * (`unavailable=<reason>`).
 * Paths are resolved through the mock's links (POST /__mock/fs/link), as the daemon follows
 * symlinks. Consent is enforced here as there: storage, fetch and a command naming a page
 * (UiContext.page_path) for a page not allowed are refused whatever the GUI sends. A new
 * owner or answer is published on the page source (docs/notes/page-access-live.md); world.ts
 * publishes a removed thread there too.
 */
import { createHash } from "node:crypto";
import { Code, ConnectError } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { create } from "@bufbuild/protobuf";
import { PageAccessSchema, PageConsent, PageOwnerSource, type CheckPageResponseSchema, type PageEventSchema } from "../src/gen/codefoundry/v1/page_pb";
import { HOME } from "./filesystem";
import artifactGroups from "./gen/artifact-groups.json";
import { cleanAbs, guarded } from "./fsRules";
import { pageCheckError, type MockShots } from "./shots";

type PageAccessInit = MessageInitShape<typeof PageAccessSchema>;
type PageEventInit = MessageInitShape<typeof PageEventSchema>;

/** The pages root: each thread's pages directory is under it, the welcome page directly in it. */
export const PAGES_ROOT = `${HOME}/.code-foundry/pages`;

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
type Answer = "allowed" | "refused";

const MAX = 256 << 10;
/** page.MaxArtifactDocument. */
const MAX_DOCUMENT = 16 << 20;
/** page.ErrUnverifiedArtifact. */
const NOT_TRUSTED = "this page is not trusted, or it changed since it was opened";
/** pagestorage.KeyMax: a key's most bytes. */
const KEY_MAX = 1024;

interface TrustRecord {
  id: string;
  manual?: boolean;
  suspended?: boolean;
  bridge?: Answer;
  binding: string;
  revision: string;
  decisions: Map<string, "allow" | "deny">;
}

const digest = (...parts: (string | Uint8Array)[]) => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p).update("\0");
  return h.digest("hex");
};

export class MockPages {
  world: PageWorld | null = null;
  /** Owners recorded by view.open.page and scripted by tests, per page and thread, with when each first did (ms). */
  private owners = new Map<string, Map<string, { how: How; at: number }>>();
  private answers = new Map<string, Answer>();
  /** The trust in each path (artifactRecord): no edit, replacement or deletion touches it. */
  private artifacts = new Map<string, TrustRecord>();
  private unavailable = new Map<string, string>();
  private storage = new Map<string, Record<string, string>>();
  /** page.allow / page.disallow calls, for tests: "allow /path". */
  calls: string[] = [];
  /** The EventService page source (world.ts sets it). */
  publish: (e: PageEventInit) => void = () => undefined;

  reset(): void {
    this.owners.clear();
    this.answers.clear();
    this.artifacts.clear();
    this.unavailable.clear();
    this.storage.clear();
    this.calls = [];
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
  private record(abs: string): TrustRecord | undefined {
    const kept = this.artifacts.get(abs);
    if (kept || !this.pagesThread(abs)) return kept;
    return { id: digest("page", abs), binding: "", revision: digest("revision", abs), decisions: new Map() };
  }

  /** A trusted page with the bytes its file has now (page.Store.edition). The document ID binds a view to them. */
  private artifactAt(abs: string) {
    const doc = this.record(abs);
    if (!doc || doc.suspended) return undefined;
    const bytes = this.world?.bytesAt(abs);
    const served = bytes && bytes.length <= MAX_DOCUMENT ? bytes : undefined;
    return { ...doc, bytes: served, documentId: served ? digest("document", doc.id, doc.binding, served) : "" };
  }

  private trustInfo(abs: string): Pick<PageAccessInit, "trustState" | "trustRevision" | "trustHistory"> {
    const doc = this.record(abs);
    if (doc && !doc.suspended) return { trustRevision: doc.revision, ...(doc.manual && { trustState: "manual" }) };
    const bytes = this.world?.bytesAt(abs);
    if (!bytes || bytes.length > MAX_DOCUMENT) return { trustState: "sandbox" };
    // trustToken: the path and the decision it would replace, not the bytes.
    return { trustState: "sandbox", trustRevision: digest(abs, doc?.revision ?? ""), trustHistory: doc && (!doc.manual || doc.decisions.size || doc.bridge === "allowed") ? "restore" : "" };
  }

  setTrust(args: Record<string, string>): PageAccessInit {
    const abs = this.resolved(args.path ?? "");
    const a = this.accessOf(abs);
    const trusted = a.trustState !== "sandbox";
    const { action } = args;
    if (!a.trustRevision || a.trustRevision !== args.revision || trusted === (action === "trust")) {
      throw new ConnectError("the page's trust or permissions changed, review them again", Code.Aborted);
    }
    const doc: TrustRecord = this.record(abs) ?? { id: crypto.randomUUID(), manual: true, binding: "", revision: "", decisions: new Map() };
    if (action === "trust") {
      doc.suspended = false;
      doc.binding = crypto.randomUUID();
    } else if (action === "untrust") doc.suspended = true;
    else if (doc.manual && !a.artifactSdk && (action === "allow-bridge" || action === "deny-bridge")) doc.bridge = action === "allow-bridge" ? "allowed" : "refused";
    else throw new ConnectError("invalid argument", Code.InvalidArgument);
    doc.revision = crypto.randomUUID();
    this.artifacts.set(abs, doc);
    this.publish({ paths: [abs] });
    return this.accessOf(abs);
  }

  /** PageAccess for a resolved page. */
  private accessOf(abs: string): PageAccessInit {
    const doc = this.artifactAt(abs);
    const owners = this.ownersOf(abs);
    const answer = doc?.manual ? doc.bridge : this.answers.get(abs);
    const answered = answer === "allowed" ? PageConsent.ALLOWED : answer === "refused" ? PageConsent.REFUSED : PageConsent.NOT_ASKED;
    const sourceOf = (how: string) => (how === "shown" ? PageOwnerSource.SHOWN : how === "written" ? PageOwnerSource.WRITTEN : PageOwnerSource.PAGES_DIRECTORY);
    const first = owners[0];
    return {
      path: abs,
      ...this.trustInfo(abs),
      artifactId: doc?.id ?? "",
      documentId: doc?.documentId ?? "",
      artifactSdk: !!doc?.bytes && /^[ \t\r\n]*<!-- cf:artifact -->/.test(new TextDecoder().decode(doc.bytes)),
      ownerThread: first?.thread ?? "",
      ownerSource: first ? sourceOf(first.how) : PageOwnerSource.UNSPECIFIED,
      owners: owners.map((o) => ({ threadId: o.thread, source: sourceOf(o.how) })),
      storagePerFile: true,
      consent: first && !doc?.manual ? PageConsent.OWNED : answered,
      answer: answered,
    };
  }

  /** PreviewFileResponse.page: never an error; a file that is no page is UNAVAILABLE with why. */
  previewPage(abs: string): PageAccessInit {
    try {
      return this.accessOf(this.resolved(abs));
    } catch (err) {
      // UnavailablePage: the reason without the store's sentinel.
      const reason = (err instanceof ConnectError ? err.rawMessage : String(err)).replace(/^(invalid argument|not found|guarded): /, "");
      return { consent: PageConsent.UNAVAILABLE, answer: PageConsent.UNAVAILABLE, unavailableReason: reason };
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

  /** The page's storage key once a thread owns it or the user allowed it; the daemon's consent errors otherwise. */
  private allowed(path: string): string {
    const abs = this.resolved(path);
    const doc = this.record(abs);
    if (doc?.suspended) throw new ConnectError("refused", Code.PermissionDenied);
    if (doc?.manual) {
      if (doc.bridge !== "allowed" || this.accessOf(abs).artifactSdk) throw new ConnectError("refused", Code.PermissionDenied);
      return abs;
    }
    if (this.ownersOf(abs).length > 0) return abs;
    const a = this.answers.get(abs);
    if (a === "refused") throw new ConnectError(`refused: the user did not allow ${abs} to use Code Foundry`, Code.PermissionDenied);
    if (a !== "allowed") throw new ConnectError(`not asked: the user has not allowed ${abs} to use Code Foundry yet`, Code.FailedPrecondition);
    return abs;
  }

  pageStorage(path: string): { values: Record<string, string> } {
    return { values: { ...this.storage.get(this.allowed(path)) } };
  }

  setPageStorage(path: string, key: string, value: string | undefined): { values: Record<string, string> } {
    // pagestorage.Check runs before the page's consent is looked at.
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
      if (bytes > MAX) throw bad("page storage is full (256 KiB per page); remove something first");
    }
    this.storage.set(abs, stored);
    // As the daemon's page.StorageChanged: every client's copies of the page read it again.
    // A write answers with the value as given; a read, with what the file holds.
    if (value === undefined || before !== value) this.publish({ storagePaths: [abs] });
    return { values: value === undefined ? { ...stored } : { ...stored, [key]: value } };
  }

  /**
   * Throws unless a command from the page at `path` (UiContext.page_path) may run, as the
   * daemon's Invoke: PermissionDenied with the page's access as a detail for a page refused or
   * not asked about.
   */
  checkInvoke(path: string): void {
    if (!path) return;
    try {
      this.allowed(path);
    } catch (err) {
      if (!(err instanceof ConnectError) || (err.code !== Code.PermissionDenied && err.code !== Code.FailedPrecondition)) throw err;
      const access = create(PageAccessSchema, this.getPage(path).page);
      throw new ConnectError(err.rawMessage, Code.PermissionDenied, undefined, [{ desc: PageAccessSchema, value: access }]);
    }
  }

  /** Throws unless the page may fetch (PageService.ProxyFetch's consent errors). */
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

  /** POST /__mock/page scripts one page's verified identity, owner, answer or unavailability. */
  script(path: string, q: { artifact?: string | null; owner?: string | null; how?: string | null; at?: string | null; consent?: string | null; unavailable?: string | null }): PageAccessInit {
    const abs = path.startsWith("~/") ? HOME + path.slice(1) : path;
    if (q.unavailable != null) {
      this.unavailable.set(abs, q.unavailable);
      return this.previewPage(abs);
    }
    this.unavailable.delete(abs);
    const real = this.world?.resolve(abs) ?? abs;
    if (q.artifact === "") this.artifacts.delete(real);
    else if (q.artifact) {
      if (this.artifacts.get(real)?.id !== q.artifact) this.artifacts.set(real, { id: q.artifact, binding: crypto.randomUUID(), revision: crypto.randomUUID(), decisions: new Map() });
    }
    if (q.owner === "") this.owners.delete(real);
    else if (q.owner) {
      const recorded = this.owners.get(real) ?? new Map<string, { how: How; at: number }>();
      recorded.set(q.owner, { how: q.how === "written" ? "written" : "shown", at: q.at ? Number(q.at) : (recorded.get(q.owner)?.at ?? Date.now()) });
      this.owners.set(real, recorded);
    }
    if (q.consent === "allowed" || q.consent === "refused") this.answers.set(real, q.consent);
    else if (q.consent === "not-asked") this.answers.delete(real);
    this.publish({ paths: [real] });
    return this.previewPage(abs);
  }

  /** page.permissions.get and .set. Only an explicit scripted identity can have decisions. */
  permissions(args: Record<string, string>, save: boolean) {
    const names = (s?: string) => (s ? s.split("\n") : []);
    const allow = names(save ? args.allow : args.request);
    const deny = save ? names(args.deny) : [];
    const requested = new Set<string>();
    if (allow.length + deny.length > artifactGroups.length) throw new ConnectError("invalid argument: too many artifact permissions", Code.InvalidArgument);
    for (const name of [...allow, ...deny]) {
      if (!artifactGroups.some((g) => g.name === name)) throw new ConnectError("invalid argument: unknown or plugin-only artifact permission", Code.InvalidArgument);
      if (requested.has(name)) throw new ConnectError(`invalid argument: repeated artifact permission ${JSON.stringify(name)}`, Code.InvalidArgument);
      requested.add(name);
    }
    if (save && !requested.size) throw new ConnectError("invalid argument: specify the artifact, revision and at least one decision", Code.InvalidArgument);
    const path = this.resolved(args.path ?? "");
    const doc = this.record(path);
    const documentId = this.artifactAt(path)?.documentId;
    if (!doc || documentId === undefined) throw new ConnectError(NOT_TRUSTED, Code.FailedPrecondition);
    if (save) {
      if (doc.id !== args.artifact || doc.revision !== args.revision) throw new ConnectError("review the artifact permissions again because a decision changed", Code.Aborted);
      let changed = false;
      for (const name of requested) {
        const answer = allow.includes(name) ? "allow" : "deny";
        if (doc.decisions.get(name) !== answer) changed = true;
        doc.decisions.set(name, answer);
      }
      if (changed) {
        doc.revision = crypto.randomUUID();
        this.artifacts.set(path, doc);
        this.publish({ paths: [path] });
      }
    }
    const groups = artifactGroups.filter((g) => doc.decisions.has(g.name) || requested.has(g.name))
      .map((g) => ({ ...g, decision: doc.decisions.get(g.name) ?? g.decision }));
    return { path, artifact_id: doc.id, document_id: documentId, revision: doc.revision, groups };
  }

  /** page.allow / page.disallow (page.Store.SetConsent): the user's answer for the page, published when it changed. */
  answer(path: string, a: Answer): PageAccessInit {
    const abs = this.resolved(path);
    const before = this.answers.get(abs);
    this.answers.set(abs, a);
    if (before !== a) this.publish({ paths: [abs] });
    this.calls.push(`${a === "allowed" ? "allow" : "disallow"} ${abs}`);
    return this.accessOf(abs);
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
    // checkThread: the asking thread when it owns the page, else its first owner; "" for a page alone the user allowed.
    const owners = this.ownersOf(abs);
    const asking = req.threadId ?? "";
    let thread: string;
    if (asking !== "" && owners.some((o) => o.thread === asking)) thread = asking;
    else if (owners[0]) thread = owners[0].thread;
    else if (this.answers.get(abs) === "allowed") thread = "";
    else throw new ConnectError(`no thread owns ${abs} and the user has not allowed it, so it would run without Code Foundry; show it first (code-foundry view.inline)`, Code.FailedPrecondition);
    let res;
    try {
      res = await shots.shoot({ width, height: PAGE_CHECK_HEIGHT, page: { path: abs, threadId: thread, settleMs, png: req.png ?? false } }, signal);
    } catch (err) {
      throw pageCheckError(err, NO_WINDOW);
    }
    return { ...(res.pageReport ? { report: res.pageReport } : {}), png: res.png, width, threadId: thread, path: abs };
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
