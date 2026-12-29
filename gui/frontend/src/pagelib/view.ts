/** @cf/view. One module instance per plugin document, with no app store. */
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { SetStateAction } from "react";
import { client, sdk } from "./client";
import { startEarly } from "./early";
import type { PageFetchResponse, PageResult } from "./result";
import type { FieldPath, Selected } from "./select";
export type { FieldPath, Selected } from "./select";
export type { PageFailure, PageFetchResponse, PageResult } from "./result";
export { parsePullRequestUrl, type PullRequestUrl } from "@/lib/prUrl";
export { useFile, useFileUrl, type FileBytes, type FileOptions, type FileRange, type FileState, type FileText, type FileUrlState } from "./useFile";
export { useUnsavedText, type UnsavedTextOptions, type UnsavedTextState } from "./useUnsavedText";
export { VirtualList, type VirtualListProps } from "./VirtualList";
export { useFind } from "./useFind";
export { Code, type CodeEdit, type CodeEditor, type CodeProps, type LineRange } from "./Code";
export { Diff, type DiffFile, type DiffInsert, type DiffLines, type DiffProps, type DiffSelection, type LineSide } from "./Diff";
export { useComparison, type CheckoutComparison, type ComparisonFile, type ComparisonState, type ComparisonTarget } from "./useComparison";
export { usePullRequestDiff, type PullRequestDiff, type PullRequestDiffState, type PullRequestDiffTarget } from "./pullRequestDiff";
export { copyText } from "./copyText";
export { Markdown, type MarkdownProps } from "./Markdown";
export { Mermaid, type MermaidDetails, type MermaidProps } from "./Mermaid";
export { Sortable, type SortableProps } from "./Sortable";
export { PluginsMenu, type PluginsMenuProps } from "./PluginsMenu";
export { usePluginActions, type PluginActionGroup, type PluginActions, type PluginActionsTarget } from "./usePluginActions";

import type { CommandTypes, DiffSource, MergeMethod, PageErrorCode, PullRequestTarget, PrefetchName, ReadTypes, WatchName } from "./operations";
export type * from "./operations";

// A page that shows a file or a diff starts on what it draws with before its own reads answer.
startEarly();

/** What a page shows. */
export interface ViewContext {
  /** Stable item scope, or the pair repo/number on a PR scope. */
  item?: string;
  repo?: string;
  number?: number;
  /** On a file scope, the file's absolute path. `projectId` and `worktreePath` are then those of
   * the checkout that holds it, and `threadId` is the thread its tab belongs to. */
  path?: string;
  /** On a file scope, the file's path in `worktreePath` as Git has it, which "diff.file" and
   * "diff.get" take. `path` need not start with `worktreePath`: it can lead through a symlink. */
  pathInWorktree?: string;
  /** On a file scope, the home folder of the user that Code Foundry runs as, symlinks resolved:
   * what "~" leads to in a path. */
  home?: string;
  threadId?: string;
  projectId?: string;
  worktreePath?: string;
  workspaceId?: string;
  terminalId?: string;
  /** In a Gallery tab, which a surface with `gallery` in its manifest draws: its images, in order,
   * with absolute paths, and the tab's `title`. There is no `path` then. */
  images?: GalleryImage[];
  title?: string;
}

/** One image of a Gallery tab. `caption` is the thread's line for it, "" for none. */
export interface GalleryImage {
  path: string;
  caption: string;
}

/** Which image a Gallery tab has open: one of its images' path. */
export interface GalleryLocation {
  path: string;
}

/** What a page with the role "file" is to do with its file: where it was opened, and what for. */
export interface ViewLocation {
  /** The line it was opened at, 1-based. Left out without one. */
  line?: number;
  /** The last line of a range, when the link named one. */
  endLine?: number;
  /** Another number for each opening at a line, also at the same one, and 0 without a line. Go to
   * the line when it is not the one last followed, and keep that one with the page's state. */
  seq: number;
  /** Open the file in the editor: a thread asked the user to edit it (`ask`). */
  edit?: true;
  /** A file that is not there is made: open it empty in the editor, and save it with "file.write"
   * and `create`. Comes with `ask`. */
  create?: true;
  /** A thread's request that the user edit the file, while it stands. */
  ask?: FileAsk;
  /** Why the file cannot be edited now, as the tab says it: it was opened for a thread that had no
   * worktree yet, so this is the project's own checkout. Show it, and offer no editor. Once the
   * thread has one, the tab moves to the file there, which is another target. */
  readOnlyReason?: string;
}

/** A thread's request to edit a file (file.open with `edit`, from a thread). */
export interface FileAsk {
  /** This request: the `tell` of the "file.write" that answers it. Another request, also with the
   * same note, has another id. */
  id: string;
  /** The thread that asked, and its name now. */
  threadId: string;
  threadName: string;
  /** What the thread said it wants, as plain text: no markup, one paragraph. Empty without one. */
  note: string;
  /** The etag a save of the user's left since the request, while the file still has it: Save and
   * tell then writes nothing ("file.write" with `tell` and `saved`). */
  saved?: string;
}

/** One commit that the tab is at: chosen from a list of commits, with the way back from it. */
export interface DiffCommit {
  /** Its full SHA. `head` is this commit, and `base` what it is compared with: its first parent. */
  sha: string;
  /** What the tab showed when the user left for the first of the commits, to go back to. Keep it
   * as it is when they go from one commit to the next. */
  back: Pick<DiffLocation, "base" | "head" | "path" | "oldPath">;
}

/** What a page with the role "diff" shows of its checkout. */
export interface DiffLocation {
  /** The two sides, as the Diff view keeps them; "diff.get" takes them as words. */
  base: DiffSource;
  head: DiffSource;
  /** The file to show, as the comparison's files have it. Left out when none was picked. */
  path?: string;
  /** Its path on the base side, if it was renamed and the app knows. */
  oldPath?: string;
  /** The commit that the two sides are, if the user chose one. Left out for any other sides, also
   * when one of them happens to name a commit. */
  commit?: DiffCommit;
  /** List only these files and folders: `paths` of "diff.get". Left out for all of them. */
  paths?: readonly string[];
  /** What to leave out: "compare", the choice of the two sides, and "files", the list. The app's
   * band above the page says who asked for it, and has the way to bring them back. Ignore a value
   * that you do not know: a later app may have more, also kinds of sides. */
  hide?: readonly ("compare" | "files")[];
  /** Another number each time the tab is opened at a file, also at the same one, and 0 before
   * that. Go to the file when there is a path and this is not the one last followed. It stays when
   * the path goes, and with what the page sets. */
  seq: number;
  /** The line of the file that the tab was opened at, counted from 1 in the version that `side`
   * has: mark it, and go to it with the file. Left out without one. It goes when the page sets
   * another file or other sides. */
  line?: number;
  /** The last line of a range from `line`. Left out for one line. */
  endLine?: number;
  /** "head", the newer version, or "base". Given with `line`. */
  side?: "base" | "head";
}

/** What a page with the role "diff" shows of a pull request, its target. */
export type PullRequestDiffLocation = Pick<DiffLocation, "path" | "seq" | "line" | "endLine" | "side">;

/** Which page a page with the role "projects" shows: a project's, a workspace's, or the index
 * with neither. */
export interface ProjectsLocation {
  /** The project whose page it is: its id, as "project.list" gives it. */
  project?: string;
  /** The workspace whose page it is: its id, as "workspace.list" gives it. */
  workspace?: string;
  /** With `project`: the checkout ("worktree.list" `path`) whose row takes the cursor once the page
   * lists it, as "project.open" with `worktree` asked. Set it to null then, so that the same row can
   * be asked for again. */
  worktree?: string;
}

/** What a page can set of its location (setLocation). Null is what a new tab has. Which members a
 * view has is its role's. */
export interface LocationChange {
  base?: DiffSource | null;
  head?: DiffSource | null;
  /** One that the view's own read takes: "diff.file", of a checkout or a pull request. "file", in a
   * Gallery tab: the image open, one of the model's images, and null for none. */
  path?: string | null;
  /** A path without it has none. It needs a path, here or already in the tab. */
  oldPath?: string | null;
  /** It goes with a `head` that is this commit, here or already in the tab. Another side without
   * it leaves the commit, and null does with the same sides. */
  commit?: DiffCommit | null;
  /** "file": only null, when the user dismissed the thread's request. Nobody is told, and the
   * editor stays. To answer it, save with `tell`. */
  ask?: null;
  /** "projects": another page. A project's page or a workspace's, which leaves the other and the
   * worktree; both null for the index. */
  project?: string | null;
  workspace?: string | null;
  /** "projects": only null, once the cursor is on the row. */
  worktree?: null;
}

export interface Snapshot<Model = ViewContext, Location = ViewLocation> {
  /** Live host controls. */
  controls?: {
    dictation?: boolean;
  };
  /** True when selected as the contents of a host tab, false in a standalone plugin tab. */
  inHostTab?: boolean;
  /** Names the plugin, the surface and the target: all that `model` says is of this one. Another
   * value means that the page was given another target. */
  instance: string;
  /** Of this instance. It says nothing about another one's. */
  version: number;
  model: Model;
  /**
   * Which part of the target the app's tab shows, for a page that draws one with a role. "file":
   * a ViewLocation, or null for a file opened with nothing more; in a Gallery tab a
   * GalleryLocation, the image open, or null for the grid. "diff": a DiffLocation
   * of a checkout, a PullRequestDiffLocation of a pull request. "projects": a ProjectsLocation, or
   * null for the index. It changes while `instance` stays, and the
   * same object comes back until it does. A page behind another tab hears of the last change once
   * it is in view again, when its reads run. Left out where there is no such tab: in a tab of the
   * plugin's own, and for a page that the CLI draws.
   */
  location?: Location | null;
  /** What this target keeps (remember): an object, or null for nothing. Read each member with care,
   * since an earlier version of the page may have saved it, even something that is no object. */
  state: unknown;
  /** This target's own draft (rememberDraft): an object, or null for nothing. */
  draft: unknown;
  /** What all pages of this surface keep together (rememberShared). Installed pages only. */
  shared?: Readonly<Record<string, unknown>>;
  reads: readonly (keyof PageReads)[];
  commands: readonly (keyof PageCommands)[];
  actions: readonly string[];
  requests: readonly string[];
}

type ReviewArgs = { head: string } & ({ verdict: "approve"; body?: string } | { verdict: "comment" | "request-changes"; body: string });
type AutoMergeArgs = { on: false } | { on?: true; method: MergeMethod; head: string };

/** What plugin.open opens: a plugin's view, and the target of its scope. An HTML page names the
 * plugin; a plugin's page opens a view of its own, and leaves it out. */
export type SurfaceTarget = { plugin?: string; view: string } & (
  | { item?: never; repo?: never; number?: never }
  | { item: string; repo?: never; number?: never }
  | ({ item?: never } & PullRequestTarget));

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
  "plugin.open": SurfaceTarget;
  "pr.review": PullRequestTarget & ReviewArgs;
  "pr.auto-merge": PullRequestTarget & AutoMergeArgs;
  /** A pull request, or without one the tab's thread's. */
  "pr.get": (PullRequestTarget & { fresh?: boolean }) | { repo?: undefined; number?: undefined; fresh?: boolean };
}>;
type ArgsOf<K extends keyof Declared> = K extends keyof DependentArgs ? DependentArgs[K] : Declared[K][0];
/** A call with ask: the app's dialog asks for what it leaves out. */
type AskedArgs<K extends keyof Declared> = Partial<ArgsOf<K>>;
/** Arguments without a required member can be left out altogether. */
type Omissible<A> = A extends Record<string, never> ? true : Partial<A> extends A ? true : false;
type Call<K extends keyof Declared, Rest extends unknown[] = []> = Omissible<Declared[K][0]> extends true
  ? [args?: ArgsOf<K>, ...Rest]
  : [args: ArgsOf<K>, ...Rest];

export interface SelectOptions<P extends string = never> {
  /**
   * Only these fields of the result, such as `["title", "checks.state"]` (FieldPath). The data
   * then has nothing else. A path that the result does not have is refused with the code
   * "invalid". Left out or empty, it is the whole result.
   */
  select?: readonly P[] | undefined;
}
/** The options of a call that takes nothing else: the signal that cancels it. */
export interface CallOptions {
  signal?: AbortSignal | undefined;
}
export interface CredentialOptions extends CallOptions {
  /** The HTTPS origin of the service that the token is for, such as "https://api.example.com". */
  origin?: string | undefined;
}
export interface ReadOptions<P extends string = never> extends SelectOptions<P>, CallOptions {}

export type PageResources = Pick<ReadTypes, WatchName>;
/** Each entry pairs the accepted arguments with the command's JSON result. */
export type PageReads = { [K in keyof ReadTypes]: [Call<K, [options?: ReadOptions]>, ReadTypes[K][1]] };
export type PageCommands = { [K in keyof CommandTypes]: [Call<K>, CommandTypes[K][1]] };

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
  /** Names the dialog among those of the page that keep a draft, so it goes with `draftContext`:
   * at most 64 letters, digits, dots, dashes and underscores. */
  id?: string;
  kind: "confirm" | "compose";
  title: string;
  confirm: string;
  subject?: string;
  description?: string;
  note?: string;
  choices?: readonly DialogChoice[];
  checkbox?: { label: string; hint?: string; disabled?: boolean };
  placeholder?: string;
  /** Keeps unsent text private to this tab, under `id`. A change of context requires acknowledgement. */
  draftContext?: string;
  /** Context of a previously submitted value supplied as initial text. */
  initialContext?: string;
  markdown?: boolean;
}

export interface DialogValue { text: string; choice: string; checked: boolean }
export type DialogResult = PageResult<DialogValue> & { draftSaved?: boolean; discarded?: boolean };
export interface WindowDialogs {
  /** Draws it over the window, from a click or a key press, and answers with what the user gave. */
  open(dialog: WindowDialog, initial?: Partial<DialogValue>, options?: CallOptions): Promise<DialogResult>;
}


export interface TabMenuItem {
  id: string;
  label: string;
  disabled?: boolean;
  /**
   * Text that the app copies when the item is chosen, before `onSelect`: up to 1,000 characters.
   * `copyText` cannot do it there, since the click was in the app's menu and not in the page.
   */
  copy?: string;
  /** A tab-menu selection can start one synchronous privileged call. */
  onSelect: () => void;
}

export interface InvokeOptions extends CallOptions {
  /**
   * Answers yes to the question the command asks first, as the CLI's --yes does, so it runs at
   * once. For a page with a clear step of its own, such as a button that says "Merge now", or a
   * user who asked for no question. Leave it out otherwise, and the app's dialog asks. It is
   * still an action: it needs the click. What else there is to ask is asked: a second question,
   * about uncommitted work.
   */
  yes?: boolean;
  /**
   * Opens the app's own dialog for the action, with what the call gives filled in, and waits for
   * what the user does there: the action's own result, or `declined` when they close it. Only an
   * action whose `dialog` command.list says, and only from a click or key. Without it, what the
   * action needs is the call's to give. Not with `yes`.
   */
  ask?: boolean;
  /**
   * Has the user pick in the app's own list, as Go to Thread shows it, and answers with what they
   * picked: `thread.goto` a thread, `pr.goto` a pull request, `file.goto` a file. Nothing opens,
   * and the page learns only the row that the user picked, never the list. `declined` when they
   * close it. Only a command whose `pick` command.list says, and only from a click or key. Not
   * with `yes` or `ask`.
   */
  pick?: boolean;
}

/** The items of a list that draws only some of them, for the app's find (onFind). */
export interface FindItems {
  /** The text of every item in order, drawn or not, as the item shows it. */
  texts: () => readonly string[];
  /** The element that shows an item, null while it is not drawn. */
  element: (index: number) => Element | null | undefined;
  /** Get an item drawn, as by scrolling to it or opening what it is in. The app waits for its element. */
  reveal: (index: number) => void;
}

export interface ViewClient {
  /**
   * Lets ⌘F find what `element` has not drawn. The app's find searches a page's drawn text by
   * itself, so this is only for a list that draws some of its items, and `Code`, `Diff` and
   * `VirtualList` (with `getText`) do it already. The app matches, counts, steps, scrolls and
   * highlights. A page can have several such elements: they and the text around them are one
   * search, from top to bottom. Returns what ends it. With React, `useFind`.
   */
  onFind(element: Element, items: FindItems): () => void;
  /** Window dialogs are there for installed pages only. */
  dialogs?: WindowDialogs;
  /** Replace this document's tab actions. Dispose to remove this exact registration. */
  setTabMenu?(items: readonly TabMenuItem[]): () => void;
  /**
   * The app's Save for this page: ⌘S in it, or what the user bound Save File to, and File ▸ Save
   * and the palette's Save File while its tab is in front. `handler` may write as from a key
   * press, as `useUnsavedText`'s `save` does. The last one given is the one. Dispose to remove it.
   */
  onSave?(handler: () => void): () => void;
  /** Gesture required. The user records and approves text in Code Foundry. No audio is shared. */
  dictate?(options?: CallOptions): Promise<PageResult<{ text: string }>>;
  /**
   * An HTTP request made by Code Foundry, for a service whose CORS rules refuse the page's own
   * fetch. Every HTTP status is an answer, so look at `data.status` too. No gesture needed.
   * Text up to 8 MiB. This Mac's own services are refused: use fetch for localhost.
   */
  fetch(url: string | URL, init?: PageFetchInit): Promise<PageResult<PageFetchResponse>>;
  /** Plugin pages and verified artifacts. The SDK never returns a stored credential. */
  readonly credentials?: {
    /** Checks for a saved entry without reading the secret. */
    status(key: string, options?: CallOptions): Promise<PageResult<{ saved: boolean; origin?: string }>>;
    /**
     * Opens the app's editor for the key, from a click or a key press. With `origin`, one HTTPS
     * origin, the user enters a bearer token for that service, which `fetch` then sends. Without,
     * it is a secret for the plugin's backend. `declined` leaves the key as it was.
     */
    configure(key: string, options?: CredentialOptions): Promise<PageResult<{ saved: boolean }>>;
    /**
     * GET with the token from the service that the user approved for it. The answer is that of the
     * client's `fetch`, for every HTTP status, but its `headers` are only those that are known to
     * tell nothing of the account: a header that is missing there may have been in the answer.
     */
    fetch(key: string, url: string | URL, options?: CallOptions): Promise<PageResult<PageFetchResponse>>;
  };
  /**
   * Self-contained pages only: keep the page working while its tab is hidden, within the user's
   * limit of such tabs.
   */
  workInBackground?(): void;
  /** Send an object to a request declared by this version of the page's own backend. */
  request<T = unknown>(name: string, input: object, options?: CallOptions): Promise<PageResult<T>>;
  /**
   * Calls back with the current value and again when it changes. Returns what stops it. Behind
   * another tab it stops after some seconds, and gives its value again once the tab is back, also
   * one that has not changed meanwhile. With `select` the value has only those fields, and
   * it is called only when one of them changed. Every listener of the same resource, arguments and
   * fields gets the same object, so never change it in place.
   */
  watch<K extends keyof PageResources, P extends FieldPath<PageResources[K][1]> = never>(
    name: K, args: PageResources[K][0], listener: (result: PageResult<Selected<PageResources[K][1], P>>) => void, options?: SelectOptions<P>,
  ): () => void;
  /** Reads once. Behind another tab it waits, with no time limit, and runs once the tab is in view. */
  read<K extends keyof PageReads, P extends FieldPath<PageReads[K][1]> = never>(
    command: K, ...args: Call<K, [options?: ReadOptions<P>]>
  ): Promise<PageResult<Selected<PageReads[K][1], P>>>;
  /**
   * Does something, from a click or a key press, in the app's own dialog for it (`ask`), which asks
   * the user for what the call leaves out: so each argument may be. Only an action whose `dialog`
   * command.list says.
   */
  invoke<K extends keyof PageCommands>(command: K, args: AskedArgs<K>, options: InvokeOptions & { ask: true }): Promise<PageResult<PageCommands[K][1]>>;
  /** Does something, from a click or a key press. The user is asked first where the command asks. */
  invoke<K extends keyof PageCommands>(command: K, ...args: [...PageCommands[K][0], options?: InvokeOptions]): Promise<PageResult<PageCommands[K][1]>>;
  /**
   * A hint that the page may soon read or watch this: the pointer rests on a row, or a tab is
   * one click away. Call what it returns when that is over, on leave or blur. If nothing ends
   * it within 150 ms, the app may read the value ahead and keep the answer for 30 seconds for
   * the next `read`, `watch` or `useResource` with the same arguments. It drops the hint when
   * the tab is not in view or there were too many, so never wait for it.
   */
  prefetch<K extends PrefetchName>(name: K, ...args: Call<K>): () => void;
  getSnapshot: <Model = ViewContext, Location = ViewLocation>() => Snapshot<Model, Location> | null;
  subscribe<Model = ViewContext, Location = ViewLocation>(listener: (snapshot: Snapshot<Model, Location>) => void): () => void;
  /**
   * Keep small JSON values for one target, across restarts: `state`, 8 KiB at most together. Only
   * the members named change. Null removes one, and null in place of the object removes all.
   * Without `instance` the target is the current one. A view that goes away after the change to
   * another target names its own, `snapshot.instance` as it had it.
   *
   * The page has the change at once. The result says whether it is kept. With "too-large" and
   * "invalid" nothing changed. After any other failure, such as "unavailable" for a page behind
   * another tab, the page still has it, and it is saved with the next one that is.
   */
  remember(change: Record<string, unknown> | null, instance?: string): Promise<PageResult<null>>;
  /** As `remember`, for `draft`: while the tab is open, in memory only, 800 KiB at most together. */
  rememberDraft(change: Record<string, unknown> | null, instance?: string): Promise<PageResult<null>>;
  /**
   * Set what the app's tab shows, for a page that draws one with a role: on "diff" the two sides
   * and the file of a checkout, the file of a pull request. It is kept with the tab, across restarts, so a
   * page opens again where the user left it. Only the members named change. The page gets the
   * change back as another `location`, once the tab has it. One that the app does not take changes
   * nothing and is an error of the page, in the plugin's log. A page in a tab behind others sets
   * nothing. `instance` is as for `remember`: a late call goes to the tab of the target it names.
   * Throws for anything but an object. Installed pages only.
   */
  setLocation?(change: LocationChange, instance?: string): void;
  /**
   * Name the app's tab that shows this page: what it shows now, such as a pull request's number
   * and title. One line: the app joins lines with a space and cuts it at 200 characters. Another
   * target's tab keeps its own name, and a page given that one sets it again. `instance` is as for
   * `remember`: a late call names the tab of the target it names. Pages in the app's tabs only.
   */
  setTitle?(text: string, instance?: string): void;
  /**
   * As `remember`, for `shared`: values of every target of this surface, 8 KiB at most together.
   * Every open page of the surface gets them. Installed pages only.
   */
  rememberShared?(change: Record<string, unknown> | null): Promise<PageResult<null>>;
  /**
   * Runs one of `snapshot.actions` in the page's backend, from a click or a key press. A refusal of
   * the backend is "failed" with its words, which the page has to show: the app does not.
   */
  act(name: string): Promise<PageResult<null>>;
}

export const view: ViewClient = client;

/** Returns null until the host delivers the first snapshot. */
export function useView<Model = ViewContext, Location = ViewLocation>(): Snapshot<Model, Location> | null {
  return useSyncExternalStore(sdk.observe, view.getSnapshot<Model, Location>);
}

/**
 * A new key starts empty. Pass null to suspend a subscription.
 *
 * `data` beside an `error` is the last value, which is there for as long as nothing says that it is
 * wrong, as while the user is offline. It goes once the thing is gone or not for the user to see,
 * and stays away until something is read again.
 *
 * Components that ask for the same resource, arguments and fields share one watch and the same
 * `data`, so never change it in place. Whatever fields each of them selects, all show a change of
 * the resource in one commit. One that mounts later begins with the value that is there.
 *
 * With `{ select }` the data has only those fields, and the component renders again only when one of
 * them changed. The options may be written in the call: the same fields are the same key.
 */
export function useResource<K extends keyof PageResources, P extends FieldPath<PageResources[K][1]> = never>(
  name: K, args: PageResources[K][0] | null, options?: SelectOptions<P>,
) {
  type State = { loading: boolean; data?: Selected<PageResources[K][1], P>; error?: string; code?: PageErrorCode };
  // A page without types may give a bare list, which would be taken for no selection at all.
  const wrong = sdk.wrongOptions(options)?.error;
  const key = args && sdk.watchKey(name, args, options?.select);
  const store = useMemo(() => wrong !== undefined ? refusing(wrong) : key === null ? suspended : sdk.watched(key), [key, wrong]);
  return useSyncExternalStore(store.subscribe, store.get as () => State);
}
const nothing = { loading: false };
const suspended = { get: () => nothing, subscribe: () => () => {} };
function refusing(error: string) {
  const state = { loading: false, error, code: "invalid" as const };
  return { get: () => state, subscribe: () => () => {} };
}

/** Save a small JSON preference for this target across reopens, as the member `name` of `state`.
 * Null is a value like any other here. The setter stays with the target it was rendered for, so a
 * view can still save while it unmounts because of another one. */
export function usePreference<T>(name: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  return useValue("state", name, initial);
}

/** Keep a small JSON preference for every target of this surface, such as line wrap. A change in
 * one open page shows in the others. Null goes back to `initial`. */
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
    const values = bag(field === "shared" ? view.getSnapshot()?.shared : sdk.valuesOf(instance)?.[field]);
    const value = typeof next === "function" ? (next as (prev: T) => T)(read(values)) : next;
    if (field === "shared") void view.rememberShared?.({ [name]: value });
    else sdk.put(field, name, value, instance);
  }, [field, instance, name, read]);
  return [read(bag(state)), set];
}
