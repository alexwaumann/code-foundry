/**
 * PageService: whether the user trusts an HTML page file, which threads own it, and
 * cf.storage and cf.fetch for a trusted one. The daemon is the authority: the GUI never
 * reads a thread's log to decide which thread a page acts for. Trust changes only through
 * page.trust; nothing here changes it. A page's own reads and writes, not user actions:
 * no command.
 */
import { PageAccessSchema, PageOwnerSource, PageService, type PageAccess, type PageEvent } from "@/gen/codefoundry/v1/page_pb";
import { ConnectError } from "@connectrpc/connect";
import { invokeCommand, type UiContextView } from "./command";
import { daemon, type DaemonConnection } from "./endpoint";
import { ANSWER_GRACE_MS, type ProxyFetchAnswer, type ProxyFetchCall } from "./proxyFetch";
import { htmlPageRef } from "./pageRef";

/** Key → the value's JSON text. */
export type PageStorageValues = Record<string, string>;

/** A trusted page, the same after every edit. */
export interface ArtifactIdentity {
  path: string;
  artifactId: string;
  documentId?: string | undefined;
}

/** One document of a trusted page: the bytes a view was served. */
export type ArtifactDocument = ArtifactIdentity & { documentId: string };

/** How its owner came to own a page; "" for no owner. */
export type PageOwnerSourceView = "shown" | "written" | "pages-directory" | "";

/** One thread that owns a page (PageOwner). */
export interface PageOwnerView {
  thread: string;
  source: Exclude<PageOwnerSourceView, "">;
}

/** PageAccess: what the daemon says about one page file. */
export interface PageAccessView {
  /** The user said that the page works, although it was written for an earlier version (lib/outdatedPage.ts). */
  updateDismissed?: boolean;
  /** The whole page API, or nothing: an untrusted page stays in the sandbox. */
  trusted: boolean;
  /** The user's own decision, not a thread's page trusted as it was made. */
  trustedByUser?: boolean;
  /** What page.trust needs to change the trust. Names the decision, not the file's content. */
  trustRevision?: string;
  /** Trusting the page again brings back what was saved for it. */
  trustHistory?: "restore";
  /** A trusted page's identity, the same after every edit. It alone grants no access. */
  artifactId?: string;
  /** The bytes a view is served, so an edit loads the page again. It never decides trust. */
  documentId?: string;
  /** Self-contained trusted HTML with the view SDK. */
  artifactSdk?: boolean;
  /** The daemon can serve this ordinary entry directly after rechecking its document ID. */
  directPreview?: boolean;
  /** The file's resolved absolute path: what storage, fetch and the page.* commands are sent. "" with `unavailable`. */
  path: string;
  /** The page's first owner: the thread it acts for where no owner of its own is given (a File tab of another thread); "" for none. */
  ownerThread: string;
  ownerSource: PageOwnerSourceView;
  /** Every thread that owns the page, the first first. */
  owners: readonly PageOwnerView[];
  /** Why this file can never be a page; "" for one that can. */
  unavailableReason: string;
}

const SOURCE: Readonly<Record<PageOwnerSource, PageOwnerSourceView>> = {
  [PageOwnerSource.UNSPECIFIED]: "",
  [PageOwnerSource.SHOWN]: "shown",
  [PageOwnerSource.WRITTEN]: "written",
  [PageOwnerSource.PAGES_DIRECTORY]: "pages-directory",
};

/** A PageAccess as the GUI reads it; null for none. */
export function toPageAccessView(p: PageAccess | undefined): PageAccessView | null {
  if (!p) return null;
  return {
    path: p.path,
    trusted: p.trusted,
    ...(p.updateDismissed && { updateDismissed: true }),
    ...(p.trustedByUser && { trustedByUser: true }),
    ...(p.trustRevision && { trustRevision: p.trustRevision }),
    ...(p.trustHistory === "restore" && { trustHistory: p.trustHistory }),
    ...(p.artifactId && { artifactId: p.artifactId }),
    ...(p.artifactId && p.documentId && {
      documentId: p.documentId,
      ...(p.artifactSdk && { artifactSdk: true }),
      ...(p.directPreview && { directPreview: true }),
    }),
    ownerThread: p.ownerThread,
    ownerSource: SOURCE[p.ownerSource],
    owners: p.owners.flatMap((o) => {
      const source = SOURCE[o.source];
      return o.threadId && source ? [{ thread: o.threadId, source }] : [];
    }),
    unavailableReason: p.unavailableReason,
  };
}

/**
 * EventService's page source: which pages to read again, never their access. `paths`
 * changed owner or trust; `removedThread`'s pages lost their owner; `all`: any page may
 * have (on connect, after missed events).
 */
export interface PageEventView {
  paths: readonly string[];
  removedThread: string;
  all: boolean;
  /** Pages whose cf.storage a write changed, from any client. */
  storagePaths: readonly string[];
}

export function toPageEventView(e: PageEvent): PageEventView {
  return { paths: [...e.paths], removedThread: e.removedThread, all: e.all, storagePaths: [...e.storagePaths] };
}

/**
 * The daemon's refusal of a command from a page that is not trusted now (Invoke's PermissionDenied with a PageAccess detail): the page's access then; null for
 * any other error.
 */
export function refusedPageOf(err: unknown): PageAccessView | null {
  if (!(err instanceof ConnectError)) return null;
  const [d] = err.findDetails(PageAccessSchema);
  return d ? toPageAccessView(d) : null;
}

/** The keys saved for a trusted page, by name, with the one service each is sent to. */
export interface PageKeys {
  /** What removing one of them is checked against. */
  revision: string;
  keys: readonly { key: string; service: string }[];
}

/** The page's saved keys (page.get), never a secret. */
export async function getPageKeys(identity: ArtifactIdentity, ctx: UiContextView, signal: AbortSignal): Promise<PageKeys> {
  const res = await invokeCommand("page.get", ctx, { path: identity.path }, undefined, { signal });
  const page = JSON.parse(res.resultJson) as { path?: string; artifactId?: string; etag?: string; credentials?: { key: string; service?: string }[] };
  if (page.path !== identity.path || page.artifactId !== identity.artifactId || !page.etag) {
    throw new Error("This page has changed. Reopen it and try again.");
  }
  return { revision: page.etag, keys: (page.credentials ?? []).map((c) => ({ key: c.key, service: c.service ?? "" })) };
}

/** Ask for the entry the host verified, never the contents of a navigable preview URL. */
export async function getArtifactDocument(
  identity: ArtifactDocument,
  signal: AbortSignal,
  conn: DaemonConnection = daemon,
): Promise<Uint8Array> {
  const { path, artifactId, documentId } = identity;
  if (!path || !artifactId || !documentId) throw new Error("Missing artifact identity");
  const client = await conn.client(PageService);
  // Without a view, the page's one message is its document (PageService.Open).
  let page: PageAccess | undefined, artifactHtml: Uint8Array | undefined;
  for await (const { update } of client.open({ page: { case: "html", value: { path, artifactId, documentId } } }, { signal })) {
    if (update.case === "html") ({ page, artifactHtml } = update.value);
    break;
  }
  if (page?.path !== path || page.artifactId !== artifactId || page.documentId !== documentId || !artifactHtml) {
    throw new Error("Could not verify the artifact document. Reload the page and try again.");
  }
  return artifactHtml;
}

/** PageService.Store: the whole storage of a page file, whichever thread it acts for. */
export async function getPageFileStorage(path: string, conn: DaemonConnection = daemon): Promise<PageStorageValues> {
  const c = await conn.client(PageService);
  const res = await c.store({ page: htmlPageRef({ path }) });
  return { ...res.values };
}

/** PageService.Store: sets key to value's JSON text, or removes it (null); the storage after. */
export async function setPageFileStorage(path: string, key: string, value: string | null, conn: DaemonConnection = daemon): Promise<PageStorageValues> {
  const c = await conn.client(PageService);
  const res = await c.store({ page: htmlPageRef({ path }), change: { case: "set", value: value === null ? { key } : { key, value } } });
  return { ...res.values };
}

/** PageService.Fetch: cf.fetch for a trusted page; aborting `signal` aborts the request in the daemon. */
export async function proxyPageFetch(path: string, call: ProxyFetchCall, opts: { signal?: AbortSignal } = {}, conn: DaemonConnection = daemon): Promise<ProxyFetchAnswer> {
  const c = await conn.client(PageService);
  const res = await c.fetch(
    { page: htmlPageRef({ path }), url: call.url, method: call.method, headers: call.headers, body: new TextEncoder().encode(call.body), timeoutMs: call.timeoutMs },
    { signal: opts.signal, timeoutMs: call.timeoutMs + ANSWER_GRACE_MS },
  );
  return { status: res.status, statusText: res.statusText, headers: { ...res.headers }, body: new TextDecoder().decode(res.body), url: res.url };
}
