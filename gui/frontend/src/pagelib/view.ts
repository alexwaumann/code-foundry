/** @cf/view. One module instance per plugin document, with no app store. */
import { useCallback, useEffect, useEffectEvent, useMemo, useSyncExternalStore } from "react";
import type { SetStateAction } from "react";
import type { PatchFile } from "./patch";
export { phraseAtCaret } from "@/lib/phraseAtCaret";
export { parsePullRequestUrl, type PullRequestUrl } from "@/lib/prUrl";
export { VirtualList, type VirtualListProps } from "./VirtualList";
export { Markdown, type MarkdownProps } from "./Markdown";
export { Sortable, type SortableProps } from "./Sortable";

import type { GetViewerResponse, GetDashboardResponse, GetBranchPullRequestsResponse, GetPullRequestDetailResponse, ListReviewerCandidatesResponse } from "./resourceTypes";
export type * from "./resourceTypes";

export interface ViewContext {
  /** Stable item scope, or the pair repo/number on a PR scope. */
  item?: string;
  repo?: string;
  number?: number;
  threadId?: string;
  projectId?: string;
  worktreePath?: string;
  workspaceId?: string;
  terminalId?: string;
  view?: string;
}

export type Source = "project" | "workspace" | "threads" | "thread" | "gh" | "gitops" | "settings" | "update" | "action" | "plugin";
export interface Snapshot<Model = ViewContext> {
  /** Live host controls. Repository preferences require a PR-scoped view with the corresponding grants. */
  controls?: {
    dictation?: boolean;
    recentReviewers?: readonly { login: string; kind: "user" | "team"; name: string; avatarUrl: string }[];
    mergeMethod?: "merge" | "squash" | "rebase" | null;
  };
  /** True when selected as the contents of a host tab, false in a standalone plugin tab. */
  inHostTab?: boolean;
  instance: string;
  version: number;
  model: Model;
  state: unknown;
  draft: unknown;
  reads: readonly (keyof PageReads)[];
  commands: readonly (keyof PageCommands)[];
  actions: readonly string[];
  requests: readonly string[];
  events: readonly Source[];
}

export interface SourceEvent<T = unknown> {
  source: Source;
  snapshot: boolean;
  event: T;
}

export interface ThreadFilter {
  archived?: boolean;
  status?: "busy" | "idle" | "attention" | "error";
  state?: "starting" | "connected" | "closing" | "disconnected";
  project?: string;
  workspace?: string;
  label?: string;
  limit?: number;
}

export interface PullRequestChecks {
  repo: string;
  number: number;
  url?: string;
  headSha?: string;
  lastError?: string;
  checks: { name: string; status: string; conclusion?: string; provider: string; url?: string }[] | null;
}

export type PullRequestTaskKind = "checks" | "review" | "conversations" | "conflicts" | "behind" | "review-request";
export interface PullRequestTarget { repo: string; number: number }
export interface PullRequestRevision extends PullRequestTarget { headSha: string }
export interface DiffPart {
  headSha: string;
  baseSha: string;
  revision: string;
  more: boolean;
  truncated: boolean;
  /** Base64 bytes. A single UTF-8 character can span two parts. */
  contents: string;
}
export type { PatchFile, PatchHunk, PatchBlock } from "./patch";
export interface PageResources {
  "pr.viewer": [Record<string, never>, GetViewerResponse];
  "pr.dashboard": [{ projects?: boolean }, GetDashboardResponse];
  "pr.branch": [{ repo: string; branch: string }, GetBranchPullRequestsResponse];
  "pr.detail": [PullRequestTarget, GetPullRequestDetailResponse];
  "pr.reviewers": [PullRequestTarget & { query?: string }, ListReviewerCandidatesResponse];
}
export type ResourceResult<T> = { ok: true; data: T } | { ok: false; error: string; revoked?: boolean };
type ResourceReads = {
  [K in keyof PageResources]: [
    K extends "pr.viewer" | "pr.dashboard"
      ? [args?: PageResources[K][0], signal?: AbortSignal]
      : [args: PageResources[K][0], signal?: AbortSignal],
    PageResources[K][1],
  ];
};

/** Each entry pairs the accepted arguments with the command's JSON result. */
export interface PageReads extends ResourceReads {
  "pr.diff": [[target: PullRequestRevision & { part?: number; revision?: string }, signal?: AbortSignal], DiffPart];
  /** A GitHub-hosted raster image from the current PR detail. */
  "pr.image": [[target: PullRequestTarget & { url: string }, signal?: AbortSignal], { mime: string; contents: string }];
  "pr.file": [[target: PullRequestRevision & { path: string }, signal?: AbortSignal], { contents: string; truncated: boolean; binary: boolean; notFound: boolean }];
  "companion.status": [[args: { task: string }], { state: "missing" | "open" | "hidden"; retained: boolean }];
  "thread.list": [[filter?: ThreadFilter, signal?: AbortSignal], { threads?: ThreadSummary[] }];
  /** Artifacts must name the target. A linked plugin omits the argument and reads its linked thread. */
  "thread.get": [[target?: { id: string }, signal?: AbortSignal], ThreadSummary];
  "project.list": [[args?: Record<string, never>, signal?: AbortSignal], { projects?: { id: string; name: string; path: string; githubSlug?: string }[] }];
  "workspace.list": [[args?: Record<string, never>, signal?: AbortSignal], { workspaces?: { id: string; name: string; members?: string[]; rootPath?: string }[] }];
  /** Omission is only supported for plugins with a linked thread. */
  "pr.checks": [[target?: { "repo-slug": string; number: number }, signal?: AbortSignal], PullRequestChecks];
}

type MergeMethod = "merge" | "squash" | "rebase";
type ReviewArgs = { verdict: "approve"; body?: string } | { verdict: "comment" | "request-changes"; body: string };
type AutoMergeArgs = { off: true } | { off?: false; method: MergeMethod; headSha: string };

export type SurfaceTarget =
  | { surface: string; item?: never; repo?: never; number?: never }
  | { surface: string; item: string; repo?: never; number?: never }
  | ({ surface: string; item?: never } & PullRequestTarget);
export interface NavigationResult { existing: boolean; focused: boolean }

export interface PageCommands {
  "surface.open": [[target: SurfaceTarget], NavigationResult];
  "pr.show": [[target: PullRequestTarget], NavigationResult];
  "pr.search.open": [[args: { kind: "open" | "merged" }], null];
  "pr.github.open": [[target: PullRequestTarget], null];
  /** Only a link found in this PR. Other sites require a host prompt. */
  "pr.link.open": [[args: PullRequestTarget & { url: string }], null];
  /** Copy the host's branch name for the expected head. */
  "pr.branch.copy": [[target: PullRequestRevision], null];
  "pr.link.copy": [[target: PullRequestTarget], null];
  /** The host collects all questions and destinations. These never return thread details. */
  "pr.thread.link": [[target: PullRequestTarget], null];
  "pr.thread.ask": [[target: PullRequestTarget], null];
  "pr.thread.explain": [[target: PullRequestTarget], null];
  "pr.thread.fix": [[target: PullRequestTarget], null];
  "pr.thread.task": [[target: PullRequestTarget & { kind: PullRequestTaskKind }], null];
  "pr.diff.show": [[target: PullRequestTarget & { path?: string }], NavigationResult];
  "pr.refresh": [[target: PullRequestTarget], null];
  "pr.ready": [[target: PullRequestTarget], null];
  "pr.draft": [[target: PullRequestTarget], null];
  "pr.close": [[target: PullRequestTarget], null];
  "pr.reopen": [[target: PullRequestTarget], null];
  "pr.revert": [[target: PullRequestTarget], { number: number } | null];
  "pr.checkbox": [[args: PullRequestTarget & { index: number; text: string; checked: boolean }], null];
  "pr.review.request": [[args: PullRequestTarget & { login: string; kind?: "user" | "team"; requested?: boolean }], null];
  "pr.review": [[args: PullRequestTarget & ReviewArgs], null];
  "pr.comment": [[args: PullRequestTarget & { body: string }], null];
  "pr.merge": [[args: PullRequestTarget & { method: MergeMethod; headSha: string; deleteBranch?: boolean }], { merged: boolean; branchDeleted: boolean } | null];
  "pr.auto-merge": [[args: PullRequestTarget & AutoMergeArgs], null];
  "companion.open": [[args: { task: string }], null];
  "companion.focus": [[args: { task: string }], null];
  "companion.detach": [[args: { task: string }], null];
  /** Artifacts must supply id. Linked plugin pages omit it and use the host's target. */
  "thread.pin": [[args: { pinned: boolean; id?: string }], null];
  "thread.rename": [[args: { name: string; id?: string }], null];
  "thread.archive": [[args?: { id?: string }], null];
}

export type HostResult<T> =
  | { ok: false; error: string; revoked?: boolean; reason?: "declined" | "cancelled" | "timeout" | "failed" }
  | { ok: true; asked: true; message: string }
  | { ok: true; asked: false; exitCode: number; message: string; data: T };

export type BackendResult<T> = { ok: true; data: T } | { ok: false; error: string; reason?: "cancelled" | "timeout" | "failed" };

export interface PageFetchInit {
  /** GET by default. GET and HEAD take no body. */
  method?: string;
  /** Cookie, Origin, Host and the connection headers are refused. */
  headers?: Headers | [string, string][] | Record<string, string | number>;
  /** Text, a form, or an object or array sent as JSON. 1 MiB at most. */
  body?: string | URLSearchParams | object;
  /** Milliseconds, 30,000 by default and 120,000 at most. */
  timeout?: number;
  signal?: AbortSignal;
}
export interface PageFetchResponse {
  status: number;
  statusText: string;
  /** True for a 2xx status. */
  ok: boolean;
  /** The URL that answered, after redirects. */
  url: string;
  /** Lower-case names. No cookies. */
  headers: Record<string, string>;
  text(): string;
  /** Throws a SyntaxError if the body is not JSON. */
  json(): unknown;
}

export type ArtifactCapability = "pr.read" | "pr.review" | "pr.manage" | "pr.tasks" | "threads.read" | "threads.manage" | "projects.read" | "app.read" | "background.active";
export type ArtifactDecisions = Partial<Record<ArtifactCapability, "allow" | "deny">>;

export interface DialogChoice {
  id: string;
  label: string;
  confirm?: string;
  hint?: string;
  placeholder?: string;
  tone?: "neutral" | "success" | "danger";
  disabled?: boolean;
  optionalText?: boolean;
}

/** A window dialog uses host controls. It never runs plugin code in the shell. */
export interface WindowDialog {
  kind: "confirm" | "compose";
  title: string;
  confirm: string;
  subject?: string;
  description?: string;
  note?: string;
  choices?: readonly DialogChoice[];
  checkbox?: { label: string; hint?: string; disabled?: boolean };
  placeholder?: string;
  /** Keeps unsent text private to this tab. A change of context requires acknowledgement. */
  draftContext?: string;
  /** Context of a previously submitted value supplied as initial text. */
  initialContext?: string;
  markdown?: boolean;
}

export interface DialogValue { text: string; choice: string; checked: boolean }
export type DialogResult = BackendResult<DialogValue> & { draftSaved?: boolean; discarded?: boolean };
export interface WindowDialogs {
  register(name: string, dialog: WindowDialog): () => void;
  open(name: string, initial?: Partial<DialogValue>, signal?: AbortSignal): Promise<DialogResult>;
}


export interface TabMenuItem {
  id: string;
  label: string;
  disabled?: boolean;
  /** A tab-menu selection can start one synchronous privileged call. */
  onSelect: () => void;
}

export interface ViewClient {
  /** Registered window dialogs are available to installed pages only. */
  dialogs?: WindowDialogs;
  /** Replace this document's tab actions. Dispose to remove this exact registration. */
  setTabMenu?(items: readonly TabMenuItem[]): () => void;
  /** Gesture required. The user records and approves text in Code Foundry. No audio is shared. */
  dictate?(signal?: AbortSignal): Promise<BackendResult<string>>;
  /** Gesture required. Applies to the current repository in this window. */
  selectMergeMethod?(method: "merge" | "squash" | "rebase"): void;
  forgetReviewer?(login: string, kind: "user" | "team"): void;
  /**
   * An HTTP request made by Code Foundry, for a service whose CORS rules refuse the page's own
   * fetch. Resolves with ok for every HTTP status, so check data.ok too. No gesture or grant.
   * Text up to 8 MiB. This Mac's own services are refused: use fetch for localhost.
   */
  fetch(url: string | URL, init?: PageFetchInit): Promise<BackendResult<PageFetchResponse>>;
  /** UI 2 plugin pages and verified artifacts. The SDK never returns a stored credential. */
  readonly credentials?: {
    /** Checks for a saved entry without reading the secret. */
    status(key: string, signal?: AbortSignal): Promise<BackendResult<{ saved: boolean; origin?: string }>>;
    /** Ask the user to enter a bearer token for one HTTPS origin, from a gesture. */
    connect(key: string, origin: string, signal?: AbortSignal): Promise<BackendResult<{ saved: boolean }>>;
    /** GET JSON from the service approved at entry. Check the HTTP status on success. */
    fetch(key: string, url: string, signal?: AbortSignal): Promise<BackendResult<{ status: number; body: unknown }>>;
    /** Opens the host editor from a fresh user gesture. Cancel leaves the key alone. */
    configure(key: string, signal?: AbortSignal): Promise<BackendResult<{ saved: boolean }>>;
  };
  /** Only available in verified SDK artifacts. Installed plugins declare groups in their manifest. */
  readonly permissions?: {
    /** Resolves with the saved decision for every requested group, including denials. */
    request(groups: readonly ArtifactCapability[]): Promise<BackendResult<ArtifactDecisions>>;
    /** Updates for groups requested by this document. An empty result clears stale decisions. */
    subscribe(listener: (decisions: ArtifactDecisions) => void): () => void;
  };
  /** Send an object to a request declared by this revision of the page's own backend. */
  request<T = unknown>(name: string, input: object, signal?: AbortSignal): Promise<BackendResult<T>>;
  /** Subscribe to the current snapshot and subsequent changes. Returns the unsubscribe function. */
  watch<K extends keyof PageResources>(name: K, args: PageResources[K][0], listener: (result: ResourceResult<PageResources[K][1]>) => void): () => void;
  read<K extends keyof PageReads>(command: K, ...args: PageReads[K][0]): Promise<HostResult<PageReads[K][1]>>;
  invoke<K extends keyof PageCommands>(command: K, ...args: [...PageCommands[K][0], signal?: AbortSignal]): Promise<HostResult<PageCommands[K][1]>>;
  /** A hint for a row in a live dashboard. Pass null to cancel the dwell. */
  prefetchPullRequest(target: PullRequestTarget | null): void;
  getSnapshot: <Model = ViewContext>() => Snapshot<Model> | null;
  subscribe<Model = ViewContext>(listener: (snapshot: Snapshot<Model>) => void): () => void;
  /** Artifact streams report interruption and revocation separately from data. */
  on<T = unknown>(source: Source, listener: (event: SourceEvent<T>) => void, onError?: (failure: { error: string; revoked?: boolean }) => void): () => void;
  remember(value: unknown): void;
  rememberDraft(value: unknown): void;
  act(key: string): Promise<boolean>;
  open(kind: "thread" | "terminal"): Promise<boolean>;
}

// The injected client predates this SDK. Existing vanilla subscribers receive
// model changes only, while React also observes local preference writes.
type Bridge = ViewClient & {
  observe: (listener: () => void) => () => void;
  getThreads: () => readonly ThreadSummary[] | null;
  getThread: (id: string | undefined) => ThreadSummary | null | undefined;
};
function injected(): Bridge {
  const bridge = (window as Window & { cfView?: Bridge }).cfView;
  if (!bridge) throw new Error("@cf/view requires a Code Foundry plugin page");
  return bridge;
}
const client = injected();
export const view: ViewClient = client;

function bytes(base64: string) {
  const raw = atob(base64);
  const data = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
  return data;
}

/** One immutable patch, read in bounded parts. Reject on a changed base or content. */
export async function readPullRequestDiff(target: PullRequestRevision, signal?: AbortSignal) {
  const decoder = new TextDecoder();
  let text = "";
  let revision: string | undefined;
  for (let part = 0; part < 4; part++) {
    signal?.throwIfAborted();
    const result = await view.read("pr.diff", { ...target, part, revision }, signal);
    if (!result.ok) throw new Error(result.error);
    if (result.asked || result.exitCode) throw new Error(result.message || "Could not read the diff");
    const data = result.data;
    if (!data.revision || (revision && revision !== data.revision) || data.headSha.toLowerCase() !== target.headSha.toLowerCase()) {
      throw new Error("Diff changed while reading. Try again.");
    }
    revision = data.revision;
    text += decoder.decode(bytes(data.contents), { stream: data.more });
    if (!data.more) return { text, headSha: data.headSha, baseSha: data.baseSha, truncated: data.truncated };
  }
  throw new Error("Diff exceeds the host limit");
}

/** Load the parser on demand. Independent of permissions and the bridge. */
export async function parsePatch(text: string): Promise<PatchFile[]> {
  return (await import("./patch")).parse(text);
}

/** A file from the head repository. Check all three flags before expanding context. */
export async function readPullRequestFile(target: PullRequestRevision & { path: string }, signal?: AbortSignal) {
  const result = await view.read("pr.file", target, signal);
  if (!result.ok) throw new Error(result.error);
  if (result.asked || result.exitCode) throw new Error(result.message || "Could not read the file");
  const { contents, ...flags } = result.data;
  return { ...flags, text: flags.binary ? "" : new TextDecoder().decode(bytes(contents)) };
}

/** Returns null until the host delivers the first snapshot. */
export function useView<Model = ViewContext>(): Snapshot<Model> | null {
  return useSyncExternalStore(client.observe, view.getSnapshot<Model>);
}

/** A new key starts empty. A transient error preserves the last value for
 * the same key. Pass null to suspend a subscription. */
export function useResource<K extends keyof PageResources>(name: K, args: PageResources[K][0] | null) {
  type Data = PageResources[K][1];
  type State = { loading: boolean; data?: Data; error?: string };
  const key = JSON.stringify(args);
  const store = useMemo(() => {
    const query = JSON.parse(key) as PageResources[K][0] | null;
    let state: State = { loading: query !== null };
    return {
      get: () => state,
      subscribe: (notify: () => void) => query === null ? () => {} : client.watch(name, query, result => {
        state = result.ok ? { loading: false, data: result.data } : { ...(result.revoked ? {} : state), loading: false, error: result.error };
        notify();
      }),
    };
  }, [name, key]);
  return useSyncExternalStore(store.subscribe, store.get);
}

/** Save a small JSON preference across reopens of this page and context. */
export function usePreference<T>(name: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  return useValue("state", name, initial);
}

/** Keep a small JSON draft while the tab is hidden, in memory only. */
export function useDraft<T>(name: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  return useValue("draft", name, initial);
}

function useValue<T>(field: "state" | "draft", name: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  const state = useView()?.[field];
  function bag(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  }
  const read = useCallback((values: Record<string, unknown>) => Object.hasOwn(values, name) ? values[name] as T : initial, [initial, name]);
  const set = useCallback((next: SetStateAction<T>) => {
    const values = bag(view.getSnapshot()?.[field]);
    const value = typeof next === "function" ? (next as (prev: T) => T)(read(values)) : next;
    const updated = { ...values, [name]: value };
    if (field === "state") view.remember(updated);
    else view.rememberDraft(updated);
  }, [field, name, read]);
  return [read(bag(state)), set];
}

/** Keep one subscription through re-renders, always delivering to the latest callback. */
export function useEvent<T = unknown>(source: Source, listener: (event: SourceEvent<T>) => void): void {
  const receive = useEffectEvent(listener);
  useEffect(() => view.on<T>(source, (event) => { receive(event); }), [source]);
}

/** Fields used by the thread list. The wire format is EventService protojson. */
export interface ThreadSummary {
  id: string;
  name?: string;
  status?: "THREAD_STATUS_BUSY" | "THREAD_STATUS_IDLE" | "THREAD_STATUS_NEEDS_ATTENTION" | "THREAD_STATUS_ERROR";
  model?: string;
  statusReason?: string;
  branch?: string;
  projectId?: string;
  createdAt?: string;
  lastActivityAt?: string;
  archivedAt?: string;
  pinned?: boolean;
}

export interface ThreadListEvent {
  threadList: {
    snapshot?: { threads?: ThreadSummary[] };
    updated?: ThreadSummary;
    removedId?: string;
  };
}

const readers = new Set<() => void>();
let frame: number | undefined;
let stop: (() => void) | undefined;

function publish() {
  frame = undefined;
  for (const reader of readers) reader();
}

// The bridge applies deltas in wire order. Notify React once per frame,
// except for a snapshot, which replaces pending changes immediately.
function resetThreads() {
  if (frame !== undefined) cancelAnimationFrame(frame);
  publish();
}

function readThreads(notify: () => void) {
  readers.add(notify);
  stop ??= view.on("threads", ({ snapshot }) => {
    if (snapshot) resetThreads();
    else frame ??= requestAnimationFrame(publish);
  }, resetThreads);
  return () => {
    readers.delete(notify);
    if (readers.size) return;
    stop?.();
    stop = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };
}

/** Requires the source-wide threads grant. Null until the snapshot arrives. */
export function useThreads(): readonly ThreadSummary[] | null {
  return useSyncExternalStore(readThreads, client.getThreads);
}

/** Shares the threads grant and stream. Null while loading, undefined if absent. */
export function useThread(id: string | undefined): ThreadSummary | null | undefined {
  return useSyncExternalStore(readThreads, () => client.getThread(id));
}
