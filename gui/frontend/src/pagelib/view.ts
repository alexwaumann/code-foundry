/** @cf/view. One module instance per plugin document, with no app store. */
import { useCallback, useEffect, useEffectEvent, useMemo, useSyncExternalStore } from "react";
import type { SetStateAction } from "react";
import type { Bridge } from "./bridge";
import type { PatchFile } from "./patch";
export { phraseAtCaret } from "@/lib/phraseAtCaret";
export { parsePullRequestUrl, type PullRequestUrl } from "@/lib/prUrl";
export { VirtualList, type VirtualListProps } from "./VirtualList";
export { Code, type CodeProps, type LineRange } from "./Code";
export { copyText } from "./copyText";
export { Markdown, type MarkdownProps } from "./Markdown";
export { Sortable, type SortableProps } from "./Sortable";

import type { CommandTypes, PageErrorCode, PullRequestRevision, PullRequestTarget, ReadTypes, ThreadSummary, WatchName } from "./operations";
export type * from "./operations";

/** What a page shows. */
export interface ViewContext {
  /** Stable item scope, or the pair repo/number on a PR scope. */
  item?: string;
  repo?: string;
  number?: number;
  /** On a file scope, the file's absolute path. `projectId` and `worktreePath` are then those of
   * the checkout that holds it, and `threadId` is the thread its tab belongs to. */
  path?: string;
  /** On a file scope, the file's path in `worktreePath` as Git has it, which "git.file" and
   * "git.compare" take. `path` need not start with `worktreePath`: it can lead through a symlink. */
  pathInWorktree?: string;
  threadId?: string;
  projectId?: string;
  worktreePath?: string;
  workspaceId?: string;
  terminalId?: string;
  view?: string;
}

/** Where in its target a page was opened. */
export interface ViewLocation {
  /** 1-based. */
  line: number;
  /** The last line of a range, when the link named one. */
  endLine?: number;
  /** Another number for each opening, also at the same line. Go to the line when it is not the
   * one last followed, and keep that one with the page's state. */
  seq: number;
}

export type Source = "project" | "workspace" | "threads" | "thread" | "gh" | "gitops" | "settings" | "update" | "action" | "plugin";
export interface Snapshot<Model = ViewContext> {
  /** Live host controls. Repository preferences require a PR-scoped view. */
  controls?: {
    dictation?: boolean;
    recentReviewers?: readonly { login: string; kind: "user" | "team"; name: string; avatarUrl: string }[];
    mergeMethod?: "merge" | "squash" | "rebase" | null;
  };
  /** True when selected as the contents of a host tab, false in a standalone plugin tab. */
  inHostTab?: boolean;
  /** Names the plugin, the surface and the target: all that `model` says is of this one. Another
   * value means that the page was given another target. */
  instance: string;
  /** Of this instance. It says nothing about another one's. */
  version: number;
  model: Model;
  /** On a file scope: the line the file was opened at, or null when it was opened without one. */
  location?: ViewLocation | null;
  /** This target's own saved value (remember). */
  state: unknown;
  /** This target's own draft (rememberDraft). */
  draft: unknown;
  /** What all pages of this surface keep together (rememberShared). Installed pages only. */
  shared?: Readonly<Record<string, unknown>>;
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

export type { PatchFile, PatchHunk, PatchBlock } from "./patch";
type MergeMethod = "merge" | "squash" | "rebase";
type ReviewArgs = { verdict: "approve"; body?: string } | { verdict: "comment" | "request-changes"; body: string };
type AutoMergeArgs = { off: true } | { off?: false; method: MergeMethod; headSha: string };

export type SurfaceTarget =
  | { surface: string; item?: never; repo?: never; number?: never }
  | { surface: string; item: string; repo?: never; number?: never }
  | ({ surface: string; item?: never } & PullRequestTarget);

type Declared = ReadTypes & CommandTypes;
type KeysOf<T> = T extends unknown ? keyof T : never;
/** T accepts only what is declared, and names every declared argument: one that a declaration
 * gains does not compile until it is here too. */
type Narrowed<T extends {
  [K in keyof T]: K extends keyof Declared
    ? [KeysOf<Declared[K][0]>, KeysOf<T[K]>] extends [KeysOf<T[K]>, KeysOf<Declared[K][0]>] ? Declared[K][0] : { undeclaredOrMissing: never }
    : never;
}> = T;
/** Arguments that depend on each other, which a declaration cannot say. */
type DependentArgs = Narrowed<{
  "surface.open": SurfaceTarget;
  "pr.review": PullRequestTarget & ReviewArgs;
  "pr.auto-merge": PullRequestTarget & AutoMergeArgs;
  "pr.checks": PullRequestTarget;
  "thread.get": { id: string };
}>;
type ArgsOf<K extends keyof Declared> = K extends keyof DependentArgs ? DependentArgs[K] : Declared[K][0];
/** Arguments without a required member can be left out altogether. */
type Omissible<A> = A extends Record<string, never> ? true : Partial<A> extends A ? true : false;
type Call<K extends keyof Declared, Rest extends unknown[] = []> = Omissible<Declared[K][0]> extends true
  ? [args?: ArgsOf<K>, ...Rest]
  : [args: ArgsOf<K>, ...Rest];

export type PageResources = Pick<ReadTypes, WatchName>;
export type ResourceResult<T> = { ok: true; data: T } | { ok: false; error: string; code?: PageErrorCode; revoked?: boolean };

/** Each entry pairs the accepted arguments with the command's JSON result. */
export type PageReads = { [K in keyof ReadTypes]: [Call<K, [signal?: AbortSignal]>, ReadTypes[K][1]] };
export type PageCommands = { [K in keyof CommandTypes]: [Call<K>, CommandTypes[K][1]] };

export type HostResult<T> =
  /** A failed read has a code; an action or a navigation that did not run has a reason. */
  | { ok: false; error: string; code?: PageErrorCode; revoked?: boolean; reason?: "declined" | "cancelled" | "timeout" | "failed" }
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

export interface InvokeOptions {
  signal?: AbortSignal;
  /**
   * Answers yes to the question the command asks first, as the CLI's --yes does, so it runs at
   * once. For a page with a clear step of its own, such as a button that says "Merge now", or a
   * user who asked for no question. Leave it out otherwise, and the app's dialog asks. It is
   * still an action: it needs the click. What else there is to ask is asked: a second question,
   * about uncommitted work, which thread gets the work, where a link leads.
   */
  yes?: boolean;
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
   * fetch. Resolves with ok for every HTTP status, so check data.ok too. No gesture needed.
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
  /**
   * Trusted pages only, kept for older ones: a trusted page has the whole API, so every group
   * is allowed at once and never changes. Requesting background.active still has an effect: it
   * keeps the page working while its tab is hidden, within the user's tab limit.
   */
  readonly permissions?: {
    request(groups: readonly ArtifactCapability[]): Promise<BackendResult<ArtifactDecisions>>;
    /** Never calls back. */
    subscribe(listener: (decisions: ArtifactDecisions) => void): () => void;
  };
  /** Send an object to a request declared by this revision of the page's own backend. */
  request<T = unknown>(name: string, input: object, signal?: AbortSignal): Promise<BackendResult<T>>;
  /** Subscribe to the current snapshot and subsequent changes. Returns the unsubscribe function. */
  watch<K extends keyof PageResources>(name: K, args: PageResources[K][0], listener: (result: ResourceResult<PageResources[K][1]>) => void): () => void;
  read<K extends keyof PageReads>(command: K, ...args: PageReads[K][0]): Promise<HostResult<PageReads[K][1]>>;
  invoke<K extends keyof PageCommands>(command: K, ...args: [...PageCommands[K][0], options?: AbortSignal | InvokeOptions]): Promise<HostResult<PageCommands[K][1]>>;
  /** A hint for a row in a live dashboard. Pass null to cancel the dwell. */
  prefetchPullRequest(target: PullRequestTarget | null): void;
  getSnapshot: <Model = ViewContext>() => Snapshot<Model> | null;
  subscribe<Model = ViewContext>(listener: (snapshot: Snapshot<Model>) => void): () => void;
  /** Artifact streams report interruption and revocation separately from data. */
  on<T = unknown>(source: Source, listener: (event: SourceEvent<T>) => void, onError?: (failure: { error: string; revoked?: boolean }) => void): () => void;
  /**
   * Keep a small JSON value for one target: 8 KiB at most, across restarts. It replaces the one
   * from before. Without `instance` the target is the current one. A view that goes away after
   * the change to another target names its own, `snapshot.instance` as it had it. One that this
   * document never showed is ignored.
   */
  remember(value: unknown, instance?: string): void;
  /** Keep a JSON draft for one target while its tab is open, in memory only. `instance` is as for `remember`. */
  rememberDraft(value: unknown, instance?: string): void;
  /**
   * Keep values for every target of this surface: 8 KiB of JSON at most together, across
   * restarts. Only the members named change, and null removes one. Every open page of the
   * surface gets them in `shared`. False when they would take more, and then nothing changes.
   * Throws for anything but an object. Installed pages only.
   */
  rememberShared?(patch: Record<string, unknown>): boolean;
  act(key: string): Promise<boolean>;
  open(kind: "thread" | "terminal"): Promise<boolean>;
}

// The injected client predates this SDK. Existing vanilla subscribers receive
// model changes only, while React also observes local preference writes.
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
  type State = { loading: boolean; data?: Data; error?: string; code?: PageErrorCode };
  const key = JSON.stringify(args);
  const store = useMemo(() => {
    const query = JSON.parse(key) as PageResources[K][0] | null;
    let state: State = { loading: query !== null };
    return {
      get: () => state,
      subscribe: (notify: () => void) => query === null ? () => {} : client.watch(name, query, result => {
        state = result.ok ? { loading: false, data: result.data } : { ...(result.revoked ? {} : state), loading: false, error: result.error, code: result.code };
        notify();
      }),
    };
  }, [name, key]);
  return useSyncExternalStore(store.subscribe, store.get);
}

/** Save a small JSON preference for this target across reopens. The setter stays with the target
 * it was rendered for, so a view can still save while it unmounts because of another one. */
export function usePreference<T>(name: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  return useValue("state", name, initial);
}

/** Keep a small JSON preference for every target of this surface, such as line wrap. A change in
 * one open page shows in the others. */
export function useSharedPreference<T>(name: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  return useValue("shared", name, initial);
}

/** Keep a small JSON draft for this target while the tab is hidden, in memory only. Its setter is
 * as that of usePreference. */
export function useDraft<T>(name: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  return useValue("draft", name, initial);
}

function useValue<T>(field: "state" | "draft" | "shared", name: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  const snapshot = useView();
  const instance = snapshot?.instance;
  const state = snapshot?.[field];
  function bag(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  }
  const read = useCallback((values: Record<string, unknown>) => Object.hasOwn(values, name) ? values[name] as T : initial, [initial, name]);
  const set = useCallback((next: SetStateAction<T>) => {
    const values = bag(field === "shared" ? view.getSnapshot()?.shared : client.valuesOf(instance)?.[field]);
    const value = typeof next === "function" ? (next as (prev: T) => T)(read(values)) : next;
    if (field === "shared") {
      view.rememberShared?.({ [name]: value });
      return;
    }
    const updated = { ...values, [name]: value };
    if (field === "state") view.remember(updated, instance);
    else view.rememberDraft(updated, instance);
  }, [field, instance, name, read]);
  return [read(bag(state)), set];
}

/** Keep one subscription through re-renders, always delivering to the latest callback. */
export function useEvent<T = unknown>(source: Source, listener: (event: SourceEvent<T>) => void): void {
  const receive = useEffectEvent(listener);
  useEffect(() => view.on<T>(source, (event) => { receive(event); }), [source]);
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
