/**
 * New-thread drafts, one per project, one per workspace and one without a project (keyed
 * by draftKey in lib/compose.ts: the project id, "ws:<workspace id>", or "home:"), so switching the selection away
 * and back keeps what was typed and attached. Kept in memory here; the window shell keeps the
 * drafts, threads' and spaces' texts across a restart (shell/composerDrafts.ts), with a record of
 * each staged attachment (attachmentRecords, restoreAttachments). Also caches each project's
 * branches (git.branch.list) for the Work in and Branch from pickers.
 *
 * The draft's text is the prompt with inline tags as tokens (lib/prompt.ts: attachment
 * chips, skills, files); the attachments are the images and PDFs themselves (the tiles).
 * A chip refers to an attachment by id; removing a chip from the text keeps the
 * attachment. Skill and file tags of a project go when the project leaves the draft.
 * A citation tag (text quoted from one of Claude's answers) refers to its body in
 * `citations` by id, the way a chip refers to its attachment: kept when the tag is
 * deleted (undo brings it back), gone with the draft.
 *
 * A PDF's page count comes from pdf.js (lib/pdf.ts, loaded on the first PDF) a moment
 * after it is added, and its first-page thumbnail after that; the inline cap and the
 * "reads it page by page" notice apply once the count is in (settlePdf).
 *
 * Every attachment is staged (ThreadService.StageAttachment) as it is attached: a dropped or
 * picked path at once, a pasted or browser-picked file in the background (stageSoon; a PDF
 * once counted), quietly, again when the daemon answers after it did not. One put back after a
 * restart has no bytes (file and url null) until a composer showing it reads them back
 * (loadDraftAttachments); one the daemon no longer has leaves the draft with the notice.
 * Sending (stageForSend) reads those first, stages what is not staged yet (never twice), and
 * invokes the thread.new registry command, like every other user action.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { listRefs, type ProjectView } from "@/api/project";
import { ATTACHMENT_MIME_TYPES, attachmentMaxBytes, MAX_INLINE_PDF_PAGES, MESSAGE_INLINE_MAX_BYTES, PDF_MIME_TYPE, stageAttachment, stageAttachmentPath } from "@/api/threads";
import { errorMessage, sendErrorMessage } from "@/api/stream";
import {
  checkAttachments,
  createdThreadId,
  inlineBytes,
  inlineCapNotice,
  longPdfNotice,
  MAX_ATTACHMENTS,
  notStagedNotice,
  sentInline,
  DEFAULT_PERMISSION,
  defaultWorktree,
  draftKey,
  movedDraft,
  setWorkIn,
  threadArgs,
  threadPlace,
  WORK_IN_SETTING_KEY,
  type AttachmentLimits,
  type ComposePermission,
  type ComposeTarget,
  type ProjectWorktree,
  type ThreadPlace,
  type WorktreeChoice,
} from "@/lib/compose";
import { unshownHints } from "@/lib/collisionHints";
import { pdfSummary } from "@/lib/pdf";
import { remapAttachmentChips } from "@/lib/setupDraft";
import { resolveSet, toggled, WORKSPACE_PRIMARY, type ResolvedSet, type SetDefaults } from "@/lib/projectSet";
import { NO_PROJECT } from "@/lib/threadRow";
import { sentComposerText } from "@/lib/userMessage";
import { draftThreadId } from "@/lib/threadDraft";
import { citationIds, prepareCitations, projectPrompt, referenceCount, removeReferences, removeProjectTags, projectTagCount, stagedPdfPages, tagsByProject } from "@/lib/prompt";
import type { Citation } from "@/lib/citation";
import { topModal } from "@/lib/modalFocus";
import { notify } from "@/lib/notify";
import { runLayoutCommand } from "@/shell/commands";
import { readAttachmentFile } from "./attachments";
import { invokeConfirmed, refreshCommands } from "./commands";
import { requestConfirm } from "./confirm";
import { showUndoToast } from "./undoToast";
import { getUiContext } from "./context";
import { useHealthStore } from "./health";
import { applyLayout, useLayoutStore } from "./layout";
import { useProjectsStore } from "./projects";
import { noteSentFrom, setupDraftJson } from "./setupActions";
import { THREAD_COMMANDS } from "./threadActions";
import { useSettingsStore } from "./settings";
import { useThreadsStore } from "./threads";
import { useUiStore, type Selection } from "./ui";
import { useWorkspacesStore } from "./workspaces";

export interface DraftAttachment {
  id: string;
  /** The file's name, MIME type and size: known before its bytes for one put back after a restart. */
  name: string;
  type: string;
  size: number;
  /**
   * The bytes; null for one put back after a restart (restoreAttachments) until they are read
   * back from the daemon (loadDraftAttachments). Always there while stagedPath is null.
   */
  file: File | null;
  kind: "image" | "pdf";
  /** Object URL of the file (an image's thumbnail, the preview), null while file is; revoked when the attachment goes away. */
  url: string | null;
  /** Daemon path once staged (at once in the background, or on send); a send and a draft kept across a restart use it. */
  stagedPath: string | null;
  /** A PDF's page count: null while it is counted, or when pdf.js could not read it. Always null for an image. */
  pages: number | null;
  /** A PDF's first page as a data URL PDF_THUMB_WIDTH px wide; null until rendered (or when it did not render), and for an image. */
  thumb: string | null;
}

/**
 * What a draft keeps of an attachment across a restart (shell/composerDrafts.ts): enough to show
 * its tile and chip and to send it, its bytes being the daemon's staged file at `path`.
 */
export interface AttachmentRecord {
  id: string;
  path: string;
  name: string;
  type: string;
  size: number;
  kind: "image" | "pdf";
  pages: number | null;
}

/** The width a PDF's first-page thumbnail is rendered at (the 64px tile at 2x). */
export const PDF_THUMB_WIDTH = 128;

/** What the composers accept (the daemon's limits, api/threads.ts). */
export const ATTACHMENT_LIMITS: AttachmentLimits = {
  types: ATTACHMENT_MIME_TYPES,
  pdfType: PDF_MIME_TYPE,
  maxBytes: attachmentMaxBytes,
  maxInlineBytes: MESSAGE_INLINE_MAX_BYTES,
  maxInlinePages: MAX_INLINE_PDF_PAGES,
};

/** idle: editable. attaching: staging attachments. starting: thread.new in flight. */
export type DraftPhase = "idle" | "attaching" | "starting";

export interface Draft {
  /** The prompt, tags as tokens (`![name](cf-attachment://<id>)`, `[/name](cf-skill://…)`, …). */
  text: string;
  attachments: readonly DraftAttachment[];
  /** null: the settings default (threads.default_model / default_effort). */
  model: string | null;
  effort: string | null;
  permission: ComposePermission;
  /**
   * null: the default, resolved live from threads.default_worktree (projectWorktree for
   * a single project, lib/compose setWorkIn for a set).
   */
  worktree: WorktreeChoice | null;
  /**
   * The branch new worktrees branch from (Branch from): a name every git project of the
   * set has; null: each project's default branch (no base sent: the daemon's rule).
   */
  base: string | null;
  /**
   * The projects the thread works in, in the order they were picked (lib/projectSet);
   * null: the target's (its project, or its workspace's members).
   */
  projects: readonly string[] | null;
  /** The workspace the thread references; "" none; null: the target's (a workspace target's own). */
  workspace: string | null;
  /**
   * Where the thread runs: a project of the set, or "workspace" (the workspace's folder);
   * null: the default (the workspace's default primary, else the first picked project).
   * For a like draft: the primary the user picked over the thread's own.
   */
  primary: string | null;
  phase: DraftPhase;
  /** Why the last send failed. */
  error: string | null;
  /** Attachments that were rejected (type, size, count, inline cap), and PDFs Claude reads page by page; " · " between. */
  notice: string | null;
  /** Citation bodies by id (the text's `cf-cite://<id>` tokens name them). */
  citations: Readonly<Record<string, Citation>>;
}

/** A project's branches (listRefs's branches, newest commit first) and default branch. */
export interface RefsState {
  status: "loading" | "ready" | "error";
  branches: readonly string[];
  defaultBranch: string;
  error: string | null;
}

/** The attachment shown in the preview lightbox. */
export interface AttachmentPreview {
  /** The draft (draftKey) the attachment belongs to. */
  draftKey: string;
  id: string;
  /** Focused again when the preview closes (the thumbnail, or the prompt for a chip). */
  returnFocus: HTMLElement | null;
  /** False while closing: the last preview stays for the exit animation and focus return. */
  open: boolean;
}

interface ComposeState {
  drafts: Readonly<Record<string, Draft>>;
  refs: Readonly<Record<string, RefsState>>;
  preview: AttachmentPreview | null;
}

export const emptyDraft: Draft = {
  text: "",
  attachments: [],
  model: null,
  effort: null,
  permission: DEFAULT_PERMISSION,
  worktree: null,
  base: null,
  projects: null,
  workspace: null,
  primary: null,
  phase: "idle",
  error: null,
  notice: null,
  citations: {},
};


export const useComposeStore = create<ComposeState>()(() => ({ drafts: {}, refs: {}, preview: null }));

// A resident may start over under the same thread id. A file read, send or
// message recovery begun before that boundary must not write to its new draft.
const resets = new Map<string, number>();

export function draftLifetime(key: string): () => boolean {
  const id = draftThreadId(key) ?? "";
  const before = resets.get(id);
  return () => resets.get(id) === before;
}

export function resetThreadDrafts(threadId: string): void {
  resets.set(threadId, (resets.get(threadId) ?? 0) + 1);
  const { drafts, preview } = useComposeStore.getState();
  if (preview && draftThreadId(preview.draftKey) === threadId) useComposeStore.setState({ preview: null });
  for (const key of Object.keys(drafts)) if (draftThreadId(key) === threadId) clearDraft(key);
}

export function getDraft(key: string): Draft {
  return useComposeStore.getState().drafts[key] ?? emptyDraft;
}

/** One field of a draft (narrow selector). */
export function useDraft<K extends keyof Draft>(key: string, field: K): Draft[K] {
  return useComposeStore((s) => (s.drafts[key] ?? emptyDraft)[field]);
}

export function updateDraft(key: string, patch: Partial<Draft>): void {
  useComposeStore.setState((s) => ({ drafts: { ...s.drafts, [key]: { ...(s.drafts[key] ?? emptyDraft), ...patch } } }));
}

/**
 * Runs the thread in another project of its set (or "workspace", the workspace's folder).
 * The base stays: it is a branch every git project of the set has, whichever runs it.
 */
export function setPrimary(key: string, primary: string): void {
  const d = getDraft(key);
  if (d.primary === primary) return;
  updateDraft(key, { primary, error: null });
}

/** The set a target starts with: its project, or its workspace's members and the workspace. */
export function targetDefaults(t: ComposeTarget): SetDefaults {
  switch (t.kind) {
    case "project":
      return { projects: [t.projectId], workspace: "" };
    case "workspace":
      return { projects: useWorkspacesStore.getState().byId[t.workspaceId]?.members.map((m) => m.projectId) ?? [], workspace: t.workspaceId };
    default:
      return { projects: [], workspace: "" };
  }
}

/** A draft's set now (lib/projectSet resolveSet over the projects and workspaces stores). */
export function draftSet(target: ComposeTarget, d: Pick<Draft, "projects" | "workspace" | "primary">): ResolvedSet {
  const projects = useProjectsStore.getState().byId;
  const workspaces = useWorkspacesStore.getState().byId;
  return resolveSet(d, targetDefaults(target), {
    known: (id) => id in projects,
    workspace: (id) => {
      const w = workspaces[id];
      return w ? { members: w.members.map((m) => m.projectId), defaultPrimary: w.defaultPrimary } : undefined;
    },
  });
}

/** "Took out 2 mentions of ghostty-playground": what a change that takes the tags of `gone` projects out of the text says; null when it takes none. */
function takenOutTitle(text: string, gone: readonly string[]): string | null {
  const n = gone.reduce((sum, id) => sum + projectTagCount(text, id), 0);
  if (n === 0) return null;
  const projects = useProjectsStore.getState().byId;
  const names = gone.filter((id) => projectTagCount(text, id) > 0).map((id) => projects[id]?.name ?? id);
  return `Took out ${n === 1 ? "a mention" : `${String(n)} mentions`} of ${listNames(names)}`;
}

/** Whether a draft still is as a change left it, in what the user edits: its text, its set and its attachments. */
function sameEdit(a: Draft, b: Draft): boolean {
  return (
    a.phase === "idle" &&
    a.text === b.text &&
    a.projects === b.projects &&
    a.workspace === b.workspace &&
    a.base === b.base &&
    a.primary === b.primary &&
    a.attachments.length === b.attachments.length &&
    a.attachments.every((x, i) => x.id === b.attachments[i]?.id)
  );
}

/**
 * A change that took text out of the draft at `key` (tags, an attachment's chips) says so, with
 * Undo, which cmd+z runs while it shows (stores/undoToast.ts): it asks nothing first, since the
 * way back is right there. The toast goes as soon as the draft is edited otherwise or sent: an
 * Undo then would take that back too.
 */
function sayTakenOut(key: string, title: string, undo: () => void): void {
  const left = getDraft(key);
  let unsubscribe: () => void = () => undefined;
  const withdraw = showUndoToast({
    level: "success",
    title,
    // Taken out as the user edits: in the dialog on top, if any (a composer in a sheet).
    madeIn: topModal(),
    undo: () => {
      unsubscribe();
      undo();
    },
    onClose: () => {
      unsubscribe();
    },
  });
  unsubscribe = useComposeStore.subscribe((s) => {
    const d = s.drafts[key];
    if (d && sameEdit(d, left)) return;
    unsubscribe();
    withdraw();
  });
}

/**
 * Writes a new set into the draft: the picked projects (and the workspace, when given),
 * with the tags of the projects that leave taken out of the text, which a toast with Undo
 * says. The base resets when the projects change. False when the draft is busy.
 */
function writeSet(target: ComposeTarget, picked: readonly string[], workspace: string | undefined): boolean {
  const key = draftKey(target);
  const d = getDraft(key);
  if (d.phase !== "idle") return false;
  const was = draftSet(target, d);
  const gone = was.picked.filter((id) => !picked.includes(id));
  let text = d.text;
  for (const id of gone) text = removeProjectTags(text, id);
  const patch: Partial<Draft> = { projects: picked, text, error: null, ...(workspace === undefined ? {} : { workspace }) };
  const next = draftSet(target, { ...d, ...patch });
  // The base is a branch the old set's git projects have in common: another set starts from the defaults.
  if (next.projectIds.length !== was.projectIds.length || next.projectIds.some((id) => !was.projectIds.includes(id))) patch.base = null;
  // A pick that left the set (or a workspace folder without its workspace) goes back to the default.
  if (d.primary !== null && d.primary !== next.primary) patch.primary = null;
  updateDraft(key, patch);
  const title = takenOutTitle(d.text, gone);
  if (title) {
    sayTakenOut(key, title, () => {
      updateDraft(key, { text: d.text, projects: d.projects, workspace: d.workspace, base: d.base, primary: d.primary, error: null });
    });
  }
  return true;
}

/**
 * Adds a project to the draft's set, or removes it (its skill and file tags go too, and a
 * toast with Undo says so). The last project of a workspace's set takes the
 * workspace reference with it, and the last project of a plain set leaves it empty: the
 * draft has no set then (the composer's empty state, nothing to send) until a project or
 * a workspace is picked, so an empty project list is never sent with a workspace (the
 * daemon would read it as all its members). Picked on the no-project composer, it moves
 * the draft to that project's composer instead.
 */
export async function toggleDraftProject(target: ComposeTarget, projectId: string): Promise<boolean> {
  if (target.kind === "home") return switchDraftTarget(target, { kind: "project", projectId });
  if (target.kind === "like") return false;
  const set = draftSet(target, getDraft(draftKey(target)));
  const last = set.picked.includes(projectId) && set.picked.length === 1;
  return writeSet(target, toggled(set.picked, projectId), last ? "" : undefined);
}

/**
 * Makes one project the draft's whole set (the heading picker's project row): no
 * workspace reference, nothing else. On the no-project composer it moves the draft to
 * that project's composer.
 */
export async function setDraftProject(target: ComposeTarget, projectId: string): Promise<boolean> {
  if (target.kind === "home") return switchDraftTarget(target, { kind: "project", projectId });
  if (target.kind === "like") return false;
  if (!(projectId in useProjectsStore.getState().byId)) return false;
  return writeSet(target, [projectId], "");
}

/** Empties the draft's set (the chip row's Clear): the composer's empty state until a project or a workspace is picked. */
export function clearDraftSet(target: ComposeTarget): Promise<boolean> {
  if (target.kind === "home" || target.kind === "like") return Promise.resolve(false);
  return Promise.resolve(writeSet(target, [], ""));
}

/** A draft whose set was emptied (every project of its workspace taken out): nothing to send until a project is picked. */
export function isSetEmpty(set: Pick<ResolvedSet, "projectIds" | "workspaceId">): boolean {
  return set.projectIds.length === 0 && set.workspaceId === "";
}

/**
 * Picks a workspace for the draft (the heading picker's workspace row): its members become
 * the set and it is the thread's reference (its instructions and skills). On the
 * no-project composer it moves the draft to the workspace's composer.
 */
export async function pickDraftWorkspace(target: ComposeTarget, workspaceId: string): Promise<boolean> {
  if (target.kind === "home") return switchDraftTarget(target, { kind: "workspace", workspaceId });
  if (target.kind === "like") return false;
  const ws = useWorkspacesStore.getState().byId[workspaceId];
  if (!ws) return false;
  const known = useProjectsStore.getState().byId;
  const members = ws.members.map((m) => m.projectId).filter((id) => id in known);
  return writeSet(target, members, workspaceId);
}

/**
 * Takes the referenced workspace out of the draft (the workspace chip's ×) with the
 * members it brought; projects added on top of it stay. With none, the composer's empty
 * state.
 */
export function removeDraftWorkspace(target: ComposeTarget): Promise<boolean> {
  if (target.kind === "home" || target.kind === "like") return Promise.resolve(false);
  const set = draftSet(target, getDraft(draftKey(target)));
  if (!set.workspaceId) return Promise.resolve(false);
  const ws = useWorkspacesStore.getState().byId[set.workspaceId];
  const members = new Set(ws?.members.map((m) => m.projectId) ?? []);
  return Promise.resolve(writeSet(target, set.picked.filter((id) => !members.has(id)), ""));
}

export function isDraftEmpty(d: Pick<Draft, "text" | "attachments">): boolean {
  return d.text.trim() === "" && d.attachments.length === 0;
}

let nextAttachmentId = 1;

/** A new attachment id: a1, a2, … (the text's chips name it: `cf-attachment://a3`). */
function newAttachmentId(): string {
  return `a${String(nextAttachmentId++)}`;
}

/** New ids from here on come after `id` (one put back after a restart), so none repeats it. */
function reserveAttachmentId(id: string): void {
  const n = /^a(\d+)$/.exec(id)?.[1];
  if (n !== undefined) nextAttachmentId = Math.max(nextAttachmentId, Number(n) + 1);
}

/** Revokes an attachment's object URL (none while its bytes are not loaded). */
function revoke(a: Pick<DraftAttachment, "url">): void {
  if (a.url) URL.revokeObjectURL(a.url);
}

/** A file with no type but a .pdf name (some drags and pastes) typed as a PDF. */
function withPdfType(file: File): File {
  if (file.type !== "" || !/\.pdf$/i.test(file.name)) return file;
  return new File([file], file.name, { type: PDF_MIME_TYPE, lastModified: file.lastModified });
}

function inlineOf(a: Pick<DraftAttachment, "kind" | "size" | "pages">) {
  return { kind: a.kind, size: a.size, pages: a.pages };
}

/** The bytes a draft's attachments send inline so far (lib/compose sentInline). */
function draftInlineBytes(list: readonly DraftAttachment[]): number {
  return inlineBytes(list.map(inlineOf), MAX_INLINE_PDF_PAGES);
}

function withNotice(notice: string | null, add: string): string {
  return notice ? `${notice} · ${add}` : add;
}

/** A new attachment of a file in hand (a new id, its object URL). */
function attachmentOf(file: File, stagedPath: string | null, pages: number | null): DraftAttachment {
  return {
    id: newAttachmentId(),
    name: file.name,
    type: file.type,
    size: file.size,
    file,
    kind: file.type === PDF_MIME_TYPE ? "pdf" : "image",
    url: URL.createObjectURL(file),
    stagedPath,
    pages,
    thumb: null,
  };
}

/** The draft that holds an attachment now (a draft can have moved to another key meanwhile), and the attachment. */
function findAttachment(id: string): { key: string; a: DraftAttachment } | null {
  for (const [key, d] of Object.entries(useComposeStore.getState().drafts)) {
    const a = d.attachments.find((x) => x.id === id);
    if (a) return { key, a };
  }
  return null;
}

/** Patches an attachment in every draft that holds it (a draft being started is under two keys for a moment). */
function patchAttachment(id: string, patch: Partial<DraftAttachment>): void {
  useComposeStore.setState((s) => {
    let drafts: Record<string, Draft> | null = null;
    for (const [key, d] of Object.entries(s.drafts)) {
      if (!d.attachments.some((a) => a.id === id)) continue;
      drafts ??= { ...s.drafts };
      drafts[key] = { ...d, attachments: d.attachments.map((a) => (a.id === id ? { ...a, ...patch } : a)) };
    }
    return drafts ? { drafts } : s;
  });
}

/** Stages in flight, by attachment id: a pasted file's in the background, or a send's. */
const stages = new Map<string, Promise<string>>();
/** Background work that ends in a stage (a PDF counted first), for settleStaging. */
const background = new Set<Promise<unknown>>();
/** PDFs being counted (pdf.js): staged once the count is known, which goes with the file. */
const counting = new Set<string>();

function track(p: Promise<unknown>): void {
  background.add(p);
  const done = () => {
    background.delete(p);
  };
  p.then(done, done);
}

/**
 * Stages an attachment's file (ThreadService.StageAttachment) once: a stage under way is waited
 * for, never started again. The path goes onto the attachment wherever it is by then.
 */
function stage(a: DraftAttachment): Promise<string> {
  if (a.stagedPath !== null) return Promise.resolve(a.stagedPath);
  const running = stages.get(a.id);
  if (running) return running;
  if (!a.file) return Promise.reject(new Error(`${a.name}: not loaded`));
  const p = stageAttachment(a.file, a.pages).then((path) => {
    if (findAttachment(a.id)?.a.stagedPath === null) patchAttachment(a.id, { stagedPath: path });
    return path;
  });
  stages.set(a.id, p);
  const done = () => {
    if (stages.get(a.id) === p) stages.delete(a.id);
  };
  p.then(done, done);
  return p;
}

/**
 * Stages a pasted or picked file in the background, so a draft kept across a restart has it on
 * the daemon (shell/composerDrafts.ts keeps only staged ones). Quiet when it fails (the daemon
 * unreachable, a file it refuses): it is staged again when the daemon is back, and on send, which
 * says why it failed. A PDF waits for its count.
 */
function stageSoon(id: string): Promise<void> {
  const at = findAttachment(id);
  if (!at || at.a.stagedPath !== null || !at.a.file || counting.has(id)) return Promise.resolve();
  const p = stage(at.a).then(
    () => undefined,
    () => undefined,
  );
  track(p);
  return p;
}

// The daemon answers again: what was pasted while it could not be reached is staged now.
useHealthStore.subscribe((s, prev) => {
  if (s.status !== "ok" || prev.status === "ok") return;
  for (const d of Object.values(useComposeStore.getState().drafts)) for (const a of d.attachments) void stageSoon(a.id);
});

/**
 * Waits for the background stages under way (and the PDF counts before them), at most `ms`:
 * a restart saves the drafts after them (shell/composerDrafts.ts saveComposerDrafts).
 */
export async function settleStaging(ms: number): Promise<void> {
  const all = Promise.allSettled([...background, ...stages.values()]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([all, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

/**
 * Adds pasted, dropped or picked files; rejects other types, oversized files, more than
 * 10, and images over the inline cap. Returns the ones added (the editor puts chips for
 * them into the text). Each is staged in the background at once (a PDF once it is counted
 * and its first page rendered: settlePdf), so the draft keeps it across a restart.
 */
export function addAttachments(key: string, files: readonly File[]): DraftAttachment[] {
  if (files.length === 0) return [];
  const d = getDraft(key);
  const { accepted, rejected } = checkAttachments(files.map(withPdfType), { count: d.attachments.length, inlineBytes: draftInlineBytes(d.attachments) }, ATTACHMENT_LIMITS);
  const added = accepted.map((file) => attachmentOf(file, null, null));
  updateDraft(key, { attachments: [...d.attachments, ...added], notice: rejected.length > 0 ? rejected.join(" · ") : null });
  for (const a of added) {
    if (a.kind === "pdf") track(summarizePdf(a).then(() => stageSoon(a.id)));
    else void stageSoon(a.id);
  }
  return added;
}

/** The last segment of a path. */
function baseName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() ?? path;
}

interface StagedPath {
  name: string;
  type: string;
  size: number;
  /** A PDF's count from the staged name (null: an estimate, or an image). */
  pages: number | null;
  file: File;
  stagedPath: string;
}

/** Stages one dropped or picked path and reads it back as a File named like the original. */
async function stagePath(path: string): Promise<StagedPath> {
  const stagedPath = await stageAttachmentPath(path);
  // Read straight from the daemon: the draft keeps its own File, so the thread's shared
  // cache (stores/attachments) need not hold a second copy.
  const blob = await readAttachmentFile(stagedPath);
  if (!blob) throw new Error("staged, but the daemon did not serve it back");
  const name = baseName(path);
  const file = new File([blob], name, { type: blob.type });
  return { name, type: file.type, size: file.size, pages: file.type === PDF_MIME_TYPE ? stagedPdfPages(stagedPath) : null, file, stagedPath };
}

/**
 * Adds image and PDF paths dropped on the composer or picked in the native open panel
 * (lib/droppedPaths splitDroppedPaths' attach list; the Wails host hands over paths, never
 * File objects). Each is staged by path at once (ThreadService.StageAttachment) and read
 * back (ReadAttachment, the thread's loader) as the attachment's file, so its tile, chip
 * and preview are a pasted file's and the send reuses the staged path. The count cap
 * applies before staging; the daemon refuses unsupported content, files over the size
 * cap and vanished paths ("<name>: <its message>" in the notice); the inline cap applies
 * once the size, and a PDF's page count from the staged name, are known. Resolves to the
 * ones added (the editor puts chips for them into the text).
 */
export async function addAttachmentPaths(key: string, paths: readonly string[]): Promise<DraftAttachment[]> {
  if (paths.length === 0) return [];
  const current = draftLifetime(key);
  const room = Math.max(0, MAX_ATTACHMENTS - getDraft(key).attachments.length);
  const take = paths.slice(0, room);
  const notices: string[] = [];
  if (paths.length > take.length) notices.push(`At most ${String(MAX_ATTACHMENTS)} attachments per message; ${String(paths.length - take.length)} not attached`);
  const results = await Promise.allSettled(take.map(stagePath));
  if (!current()) return [];
  const staged: StagedPath[] = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") staged.push(r.value);
    else notices.push(`${baseName(take[i] ?? "")}: ${errorMessage(r.reason)}`);
  });
  const d = getDraft(key);
  const { accepted, rejected } = checkAttachments(staged, { count: d.attachments.length, inlineBytes: draftInlineBytes(d.attachments) }, ATTACHMENT_LIMITS);
  notices.push(...rejected);
  const added = accepted.map((a) => attachmentOf(a.file, a.stagedPath, a.pages));
  for (const a of added) if (a.pages !== null && a.pages > MAX_INLINE_PDF_PAGES) notices.push(longPdfNotice(a.name, a.pages));
  updateDraft(key, { attachments: [...d.attachments, ...added], notice: notices.length > 0 ? notices.join(" · ") : null });
  for (const a of added) if (a.kind === "pdf") void summarizePdf(a);
  return added;
}

/**
 * Puts attachments back that were staged and sent already (a failed message's, by the
 * composer notice's Edit: stores/threadActions editThreadMessage). No checks: they went
 * out like this once (the daemon checks again on send). Each send reuses its staged path;
 * a PDF has its count from the staged name, then its thumbnail. Returns them in order.
 */
export function addStagedAttachments(key: string, files: readonly { file: File; stagedPath: string }[]): DraftAttachment[] {
  if (files.length === 0) return [];
  const added = files.map(({ file, stagedPath }) => attachmentOf(file, stagedPath, file.type === PDF_MIME_TYPE ? stagedPdfPages(stagedPath) : null));
  updateDraft(key, { attachments: [...getDraft(key).attachments, ...added] });
  for (const a of added) if (a.kind === "pdf") void summarizePdf(a);
  return added;
}

/**
 * What a draft keeps of its attachments across a restart: a record of each one staged (one not
 * staged yet is kept once it is).
 */
export function attachmentRecords(list: readonly DraftAttachment[]): AttachmentRecord[] {
  return list.flatMap((a) => (a.stagedPath === null ? [] : [{ id: a.id, path: a.stagedPath, name: a.name, type: a.type, size: a.size, kind: a.kind, pages: a.pages }]));
}

/** The attachment ids any draft has now. */
function attachmentIdsInUse(): Set<string> {
  return new Set(Object.values(useComposeStore.getState().drafts).flatMap((d) => d.attachments.map((a) => a.id)));
}

/**
 * Attachments put back from their records (a draft kept across a restart: shell/composerDrafts.ts),
 * before their bytes: a tile, a chip and a send need only the record, the daemon having the file;
 * the bytes load once a composer shows the draft (loadDraftAttachments). Each keeps its id, so the
 * text's chips still name it, unless a draft has that id already: it then gets a new one and the
 * text's chips follow (the text returned). No id made later repeats one put back.
 */
export function restoreAttachments(records: readonly AttachmentRecord[], text: string): { attachments: DraftAttachment[]; text: string } {
  for (const r of records) reserveAttachmentId(r.id);
  const used = attachmentIdsInUse();
  const renamed = new Map<string, string>();
  const attachments = records.map((r): DraftAttachment => {
    let id = r.id;
    if (used.has(id)) {
      id = newAttachmentId();
      renamed.set(r.id, id);
    }
    used.add(id);
    return { id, name: r.name, type: r.type, size: r.size, file: null, kind: r.kind, url: null, stagedPath: r.path, pages: r.pages, thumb: null };
  });
  return { attachments, text: renamed.size > 0 ? remapAttachmentChips(text, (id) => renamed.get(id) ?? id) : text };
}

/** Gives an attachment put back after a restart its bytes, read back from the daemon (and a PDF its thumbnail). */
function takeBytes(a: DraftAttachment, blob: Blob): void {
  const now = findAttachment(a.id)?.a;
  if (!now || now.file) return;
  const file = new File([blob], a.name, { type: blob.type || a.type });
  patchAttachment(a.id, { file, url: URL.createObjectURL(file) });
  if (a.kind === "pdf") void summarizePdf({ ...now, file });
}

/**
 * Attachments put back after a restart whose staged file the daemon no longer has (it removes
 * them after 7 days) leave every draft that holds them, with the notice the app gives for this.
 * Their chips stay in the text and show as removed.
 */
function dropGone(gone: readonly DraftAttachment[]): void {
  if (gone.length === 0) return;
  const ids = new Set(gone.map((a) => a.id));
  for (const [key, d] of Object.entries(useComposeStore.getState().drafts)) {
    const out = d.attachments.filter((a) => ids.has(a.id));
    if (out.length === 0) continue;
    for (const a of out) revoke(a);
    updateDraft(key, { attachments: d.attachments.filter((a) => !ids.has(a.id)), notice: withNotice(d.notice, notStagedNotice(out.map((a) => a.name))) });
  }
}

/** Attachments whose bytes are being read back, by id. */
const loading = new Set<string>();

/**
 * Reads back the bytes of a draft's attachments put back after a restart, while a composer shows
 * the draft (its tiles: useDraftAttachmentBytes): the tile's image, the preview and a PDF's
 * thumbnail come from them. One the daemon no longer has leaves the draft (dropGone). The daemon
 * not answering changes nothing: the next try is when it answers again.
 */
export async function loadDraftAttachments(key: string): Promise<void> {
  const todo = getDraft(key).attachments.filter((a) => a.file === null && a.stagedPath !== null && !loading.has(a.id));
  if (todo.length === 0) return;
  for (const a of todo) loading.add(a.id);
  try {
    const blobs = await Promise.all(todo.map((a) => readAttachmentFile(a.stagedPath ?? "").catch(() => undefined)));
    todo.forEach((a, i) => {
      const blob = blobs[i];
      if (blob) takeBytes(a, blob);
    });
    dropGone(todo.filter((_, i) => blobs[i] === null));
  } finally {
    for (const a of todo) loading.delete(a.id);
  }
}

/**
 * Reads back the bytes of a draft's attachments put back after a restart while a component that
 * shows them is mounted (a composer's tiles: loadDraftAttachments), and again once the daemon
 * answers after it did not.
 */
export function useDraftAttachmentBytes(key: string): void {
  const unread = useComposeStore((s) => (s.drafts[key]?.attachments ?? []).some((a) => a.file === null));
  const online = useHealthStore((s) => s.status === "ok");
  useEffect(() => {
    if (unread && online) void loadDraftAttachments(key);
  }, [key, unread, online]);
}

/**
 * Gets a draft's attachments ready to send. Those put back after a restart whose bytes are not
 * read yet are read first: one the daemon no longer has leaves the draft with the notice and
 * nothing is sent (false), so a message never goes out without what the user saw attached. Then
 * each one not staged is (a stage under way is waited for, not started twice). Rejects when the
 * daemon cannot be reached, or refuses a file.
 */
export async function stageForSend(key: string): Promise<boolean> {
  const captures = citationIds(getDraft(key).text).flatMap(id => pendingCaptures.get(id) ?? []);
  if (captures.length) await Promise.all(captures);
  const draft = getDraft(key);
  const crops = new Set(citationIds(draft.text).flatMap(id => findCitation(key, id)?.region?.stagedPath ?? []));
  if (draft.attachments.length + crops.size > MAX_ATTACHMENTS) {
    throw new Error(`At most ${String(MAX_ATTACHMENTS)} files per message, including cited images. Remove a file or reference and try again.`);
  }
  const unread = getDraft(key).attachments.filter((a) => a.file === null);
  if (unread.length > 0) {
    const blobs = await Promise.all(unread.map((a) => readAttachmentFile(a.stagedPath ?? "")));
    unread.forEach((a, i) => {
      const blob = blobs[i];
      if (blob) takeBytes(a, blob);
    });
    const gone = unread.filter((_, i) => blobs[i] === null);
    if (gone.length > 0) {
      dropGone(gone);
      return false;
    }
  }
  for (const a of getDraft(key).attachments.filter((x) => x.stagedPath === null)) await stage(a);
  return true;
}

/**
 * A send the daemon refused because an attachment's staged file is gone (it names the path; a
 * draft kept for days can hold one): one whose bytes are here is staged anew by the next send,
 * one without leaves the draft with the notice. The error line for that refusal, or null for any
 * other.
 */
export function refusedAttachments(key: string, err: unknown): string | null {
  const msg = err instanceof Error ? err.message : "";
  if (!msg.includes("is not a staged attachment")) return null;
  const missingCrop = citationIds(getDraft(key).text).some(id => {
    const path = findCitation(key, id)?.region?.stagedPath;
    return path && msg.includes(path);
  });
  if (missingCrop) return "A cited image has expired. Remove that reference or cite the area again.";
  const stale = getDraft(key).attachments.filter((a) => a.stagedPath !== null && msg.includes(a.stagedPath));
  if (stale.length === 0) return null;
  const again = stale.filter((a) => a.file !== null);
  for (const a of again) patchAttachment(a.id, { stagedPath: null });
  dropGone(stale.filter((a) => a.file === null));
  return again.length > 0 ? `${again.map((a) => a.name).join(", ")}: no longer staged; send again to attach ${again.length > 1 ? "them" : "it"} anew` : "";
}

/**
 * Counts a PDF's pages, then renders its thumbnail (pdf.js, loaded on the first PDF: lib/pdf.ts).
 * Resolves with the count in: the stage and the inline cap wait for it, not for the thumbnail,
 * which waits for the page's fonts.
 */
async function summarizePdf(a: DraftAttachment): Promise<void> {
  if (!a.file) return;
  counting.add(a.id);
  try {
    const { pages, thumb } = await pdfSummary(a.file, PDF_THUMB_WIDTH);
    settlePdf(a.id, pages);
    void thumb.then((url) => {
      if (url) patchAttachment(a.id, { thumb: url });
    });
  } catch {
    // Not a PDF pdf.js reads: no count and no thumbnail. The daemon still takes it (it
    // counts with pdfinfo, else estimates) and checks the inline cap on send.
  } finally {
    counting.delete(a.id);
  }
}

/**
 * A PDF's page count arrived. It goes to every draft that holds the PDF now (a draft can
 * have moved to another target meanwhile; one that is gone ignores them; a draft being
 * started is under two keys for a moment, and the one it keeps may be either).
 * A PDF short enough to go inline that takes the message over the inline cap is removed
 * again, chips and all, with a notice (while the draft is idle and the PDF not staged yet;
 * a send under way, or a failed one the user may retry, leaves it to the daemon); a longer
 * one gets the "reads it page by page" notice.
 */
export function settlePdf(id: string, pages: number): void {
  for (const [key, d] of Object.entries(useComposeStore.getState().drafts)) {
    const a = d.attachments.find((x) => x.id === id);
    if (a) settlePdfIn(key, a, pages);
  }
}

function settlePdfIn(key: string, a: DraftAttachment, pages: number): void {
  const { id } = a;
  const d = getDraft(key);
  const settled: DraftAttachment = { ...a, pages };
  const others = d.attachments.filter((x) => x.id !== id);
  if (d.phase === "idle" && a.stagedPath === null && sentInline(inlineOf(settled), MAX_INLINE_PDF_PAGES) && draftInlineBytes(others) + a.size > MESSAGE_INLINE_MAX_BYTES) {
    revoke(a);
    updateDraft(key, { attachments: others, text: removeReferences(d.text, id), notice: withNotice(d.notice, inlineCapNotice(a.name, MESSAGE_INLINE_MAX_BYTES)) });
    return;
  }
  updateDraft(key, {
    attachments: d.attachments.map((x) => (x.id === id ? settled : x)),
    // A PDF staged by path had its count, and this notice, from the staged name already.
    notice: a.pages === null && pages > MAX_INLINE_PDF_PAGES ? withNotice(d.notice, longPdfNotice(a.name, pages)) : d.notice,
  });
}

/** Removes an attachment and every chip that refers to it. */
export function removeAttachment(key: string, id: string): void {
  const d = getDraft(key);
  const gone = d.attachments.find((a) => a.id === id);
  if (!gone) return;
  revoke(gone);
  updateDraft(key, { attachments: d.attachments.filter((a) => a !== gone), text: removeReferences(d.text, id), notice: null });
}

/**
 * The × on an attachment's tile: it goes at once with every chip of it in the text. When it had
 * chips, a toast says so, with Undo, which puts the attachment and the text back.
 */
export function takeOutAttachment(key: string, id: string): void {
  const d = getDraft(key);
  const at = d.attachments.findIndex((a) => a.id === id);
  const gone = d.attachments[at];
  if (!gone) return;
  const n = referenceCount(d.text, id);
  removeAttachment(key, id);
  if (n === 0) return;
  sayTakenOut(key, `Took out ${gone.name} and ${n === 1 ? "its mention" : `its ${String(n)} mentions`}`, () => {
    const now = getDraft(key);
    // Its object URL was revoked as it went: a new one for the same bytes (none until they are read back after a restart).
    const back = { ...gone, url: gone.file ? URL.createObjectURL(gone.file) : null };
    updateDraft(key, { attachments: [...now.attachments.slice(0, at), back, ...now.attachments.slice(at)], text: d.text, notice: null });
  });
}

/** Opens the preview of a draft's attachment; does nothing when the attachment is gone. */
export function openPreview(key: string, id: string, returnFocus: HTMLElement | null): boolean {
  if (!getDraft(key).attachments.some((a) => a.id === id)) return false;
  useComposeStore.setState({ preview: { draftKey: key, id, returnFocus, open: true } });
  return true;
}

export function closePreview(): void {
  useComposeStore.setState((s) => (s.preview?.open ? { preview: { ...s.preview, open: false } } : s));
}

// A chip is inserted synchronously. Send waits for its pixels even if the user
// presses Enter in the very same frame. An edit while staging keeps its note.
const pendingCaptures = new Map<string, Promise<void>>();

export function stageCitation(key: string, id: string, image: Promise<File>): void {
  const current = draftLifetime(key);
  const pending = image.then(file => stageAttachment(file)).then(stagedPath => {
    const c = getDraft(key).citations[id];
    if (current() && c?.region) putCitation(key, { ...c, region: { ...c.region, stagedPath } });
  }).catch(() => {
    if (current() && citationIds(getDraft(key).text).includes(id)) {
      notify({ level: "error", title: "Could not capture this area", description: "Remove the unavailable reference and try a smaller selection." });
    }
  }).finally(() => { pendingCaptures.delete(id); });
  pendingCaptures.set(id, pending);
  track(pending);
}

/** Keeps a citation's body in a draft (new, or an edited comment). */
export function putCitation(key: string, c: Citation): void {
  const d = getDraft(key);
  updateDraft(key, { citations: { ...d.citations, [c.id]: c } });
}

/** A citation's body: the draft's own, else any draft's (a token copied between composers). */
export function findCitation(key: string, id: string): Citation | undefined {
  const drafts = useComposeStore.getState().drafts;
  return drafts[key]?.citations[id] ?? Object.values(drafts).find((d) => id in d.citations)?.citations[id];
}

/**
 * The error for a draft that projects to nothing: its only content is a citation chip
 * whose body no draft has (pasted from a composer that has sent it), which the projection
 * leaves out. Sending it would be an empty message (or a thread with no prompt).
 */
export const NOTHING_TO_SEND = "Nothing to send: the quote is no longer in any draft.";

/** Why a draft whose set was emptied (isSetEmpty) does not send. */
export const NO_SET = "Pick a project or a workspace for the thread first.";

/** A citation of a draft (narrow selector; findCitation's fallback included). */
export function useCitation(key: string, id: string): Citation | undefined {
  return useComposeStore((s) => s.drafts[key]?.citations[id] ?? Object.values(s.drafts).find((d) => id in d.citations)?.citations[id]);
}

export function clearDraft(key: string): void {
  const d = useComposeStore.getState().drafts[key];
  if (!d) return;
  for (const a of d.attachments) revoke(a);
  useComposeStore.setState((s) => {
    const { [key]: _gone, ...drafts } = s.drafts;
    return { drafts };
  });
}

/** Takes a draft out as it is, its object URLs alive, for what moves its attachments elsewhere; null without one. */
export function takeDraft(key: string): Draft | null {
  const d = useComposeStore.getState().drafts[key] ?? null;
  if (!d) return null;
  useComposeStore.setState((s) => {
    const { [key]: _taken, ...drafts } = s.drafts;
    return { drafts };
  });
  return d;
}

/** Opens the project picker (thread.new's GUI presentation; see keys/bindings.ts). */
export function openNewThreadPicker(): void {
  const ui = useUiStore.getState();
  const returnTo = ui.palette.open ? ui.palette.returnTo : ui.focus;
  // Deferred: picked inside the palette, the palette closes after the presenter runs.
  queueMicrotask(() => {
    useUiStore.getState().openProjectPicker(returnTo);
  });
}

/**
 * Shows the composer for a project and focuses it. Its draft keeps what was typed and the
 * set the user made of it; an empty draft (no text, no attachments) starts again from
 * that project alone (the set, the workspace reference, the primary and the base reset),
 * so a project picked from cmd+N, the Projects page or a row is always in the set its
 * composer shows.
 */
export function composeIn(projectId: string, worktreePath?: string): void {
  if (worktreePath) updateDraft(projectId, worktreePick(projectId, worktreePath, true));
  else aloneIfEmpty(projectId);
  const ui = useUiStore.getState();
  ui.select({ kind: "compose", projectId });
  ui.focusComposer();
}

/** Whether the draft at key starts again from its project alone: empty, with a set or a workspace the user made. */
function startsAlone(d: Draft): boolean {
  return isDraftEmpty(d) && d.phase === "idle" && (d.projects !== null || d.workspace !== null);
}

/** An empty draft at key starts again from its project alone: the set, the workspace reference, the primary and the base reset. */
function aloneIfEmpty(key: string): void {
  if (startsAlone(getDraft(key))) updateDraft(key, { projects: null, workspace: null, primary: null, base: null, error: null });
}

/**
 * What the project's composer at key starts from once a checkout of it was named for it, as a
 * patch of its draft: that checkout, as its New thread here picks it (an empty draft starts again
 * from the project alone). A pick that the user made there (a worktree, a set of projects or a
 * workspace) stays instead, unless the user chose this checkout themselves (chosen: a click on its
 * New thread here, in the window or a page). composer.open --worktree gives both (the tab's
 * `worktree` and `worktreeChosen` params).
 */
export function worktreePick(key: string, path: string, chosen: boolean): Partial<Draft> {
  const d = getDraft(key);
  if (!chosen && (d.worktree !== null || d.projects !== null || d.workspace !== null)) {
    return { worktree: d.worktree, projects: d.projects, workspace: d.workspace, primary: d.primary, base: d.base };
  }
  const worktree: WorktreeChoice = { kind: "existing", path };
  if (startsAlone(d)) return { worktree, projects: null, workspace: null, primary: null, base: null, error: null };
  return { worktree, projects: d.projects, workspace: d.workspace, primary: d.primary, base: d.base };
}

/**
 * Shows the composer for a workspace and focuses it: its members are the set and it is
 * the thread's reference. The selection carries the first member's project for the
 * command context (thread.new's availability).
 */
export function composeInWorkspace(workspaceId: string): void {
  const first = useWorkspacesStore.getState().byId[workspaceId]?.members[0]?.projectId ?? "";
  const ui = useUiStore.getState();
  ui.select({ kind: "compose", projectId: first, workspaceId });
  ui.focusComposer();
}

/**
 * "New thread on this branch" (thread.new --like's presenter): the composer prefilled with
 * the thread's set, branch, primary, workspace and mode, so only the prompt is typed; the
 * daemon copies all of it from the thread. False when the thread is not known (the
 * command then runs as usual).
 */
export function composeLike(threadId: string): boolean {
  const t = useThreadsStore.getState().byId[threadId];
  if (!t) return false;
  noteLikeSource(threadId);
  // Picked in the palette: the composer takes focus when it closes, not what had it before.
  if (useUiStore.getState().palette.open) useUiStore.setState((s) => ({ palette: { ...s.palette, returnTo: "content" } }));
  // Deferred: picked inside the palette or a menu, that closes after the presenter runs.
  queueMicrotask(() => {
    const ui = useUiStore.getState();
    ui.select({ kind: "compose", projectId: t.projectId, likeThreadId: threadId });
    ui.focusComposer();
  });
  return true;
}

/** What a like draft's thread was: what its draft becomes when the thread is removed (convertGoneLikeDraft). */
interface LikeSource {
  name: string;
  projectIds: readonly string[];
  workspaceId: string;
  /** A project id, WORKSPACE_PRIMARY, or "" (no project). */
  primary: string;
  worktreeMode: boolean;
}

/** By thread id; in memory, as the drafts are. */
const likeSources = new Map<string, LikeSource>();

/** Remembers a like draft's thread as it is now (composeLike, and the like composer while it shows the thread). */
export function noteLikeSource(threadId: string): void {
  const t = useThreadsStore.getState().byId[threadId];
  if (!t) return;
  likeSources.set(threadId, {
    name: t.name,
    projectIds: t.projectIds,
    workspaceId: t.workspaceId,
    primary: t.projectId || (t.workspaceId ? WORKSPACE_PRIMARY : ""),
    worktreeMode: t.createdWorktree,
  });
}

/**
 * The like draft of a thread that was removed becomes a plain draft with the thread's set,
 * workspace and primary (the one the draft picked, else the thread's) and its mode as
 * Work in, keeping the text, attachments and options; it moves to the workspace's
 * composer (the primary project's without a workspace, No project without either) and
 * that composer shows, with a toast. A draft already waiting there keeps its text first,
 * the moved text after it. False when the thread still exists or was never seen.
 */
export function convertGoneLikeDraft(threadId: string): boolean {
  const src = likeSources.get(threadId);
  if (!src || threadId in useThreadsStore.getState().byId) return false;
  likeSources.delete(threadId);
  const fromKey = draftKey({ kind: "like", threadId });
  const d = getDraft(fromKey);
  if (d.phase !== "idle") return false;
  const known = useProjectsStore.getState().byId;
  const ids = src.projectIds.filter((id) => id in known);
  const ws = src.workspaceId && src.workspaceId in useWorkspacesStore.getState().byId ? src.workspaceId : "";
  const want = d.primary ?? src.primary;
  const primary = (want === WORKSPACE_PRIMARY && ws) || ids.includes(want) ? want : (ids[0] ?? (ws ? WORKSPACE_PRIMARY : ""));
  const to: ComposeTarget = ws
    ? { kind: "workspace", workspaceId: ws }
    : primary && primary !== WORKSPACE_PRIMARY
      ? { kind: "project", projectId: primary }
      : { kind: "home" };
  const toKey = draftKey(to);
  const waiting = useComposeStore.getState().drafts[toKey];
  const keep = waiting && !isDraftEmpty(waiting) ? waiting : undefined;
  const moved: Draft = {
    ...d,
    text: keep ? `${keep.text}\n\n${d.text}` : d.text,
    attachments: keep ? [...keep.attachments, ...d.attachments] : d.attachments,
    citations: keep ? { ...keep.citations, ...d.citations } : d.citations,
    projects: to.kind === "home" ? null : [...(primary && primary !== WORKSPACE_PRIMARY ? [primary] : []), ...ids.filter((id) => id !== primary)],
    workspace: to.kind === "home" ? null : ws,
    primary: to.kind === "home" ? null : primary || null,
    worktree: to.kind === "home" ? null : { kind: src.worktreeMode ? "new" : "current" },
    base: null,
    error: null,
  };
  useComposeStore.setState((s) => {
    if (!keep) for (const a of s.drafts[toKey]?.attachments ?? []) revoke(a);
    const { [fromKey]: _gone, ...drafts } = s.drafts;
    return { drafts: { ...drafts, [toKey]: moved }, preview: null };
  });
  const ui = useUiStore.getState();
  // Not composeIn: it would reset an empty draft's set to the project alone.
  if (to.kind === "workspace") composeInWorkspace(to.workspaceId);
  else if (to.kind === "project") ui.select({ kind: "compose", projectId: to.projectId });
  else ui.select({ kind: "compose", projectId: "", noProject: true });
  useUiStore.getState().focusComposer();
  notify({ level: "info", title: "Thread removed", description: `${src.name || threadId} was removed, so this starts a new thread.` });
  return true;
}

/**
 * Shows the composer for a thread without a project and focuses it. Its selection has
 * no project, so the command context is the compose view alone (thread.new --no-project).
 */
export function composeNoProject(): void {
  const ui = useUiStore.getState();
  ui.select({ kind: "compose", projectId: "", noProject: true });
  ui.focusComposer();
}

/** A target's display name (the project's or the workspace's, else its id; "No project"; a like draft's thread). */
export function targetName(t: ComposeTarget): string {
  switch (t.kind) {
    case "project":
      return useProjectsStore.getState().byId[t.projectId]?.name ?? t.projectId;
    case "workspace":
      return useWorkspacesStore.getState().byId[t.workspaceId]?.name ?? t.workspaceId;
    case "like":
      return useThreadsStore.getState().byId[t.threadId]?.name || t.threadId;
    case "home":
      return NO_PROJECT;
  }
}

/**
 * Moves the draft to another target (the composer heading's switch to or from No
 * project) and shows that composer, prompt focused. The draft keeps its text, images and
 * options; where it runs resets to the new target's (lib/compose movedDraft). The old key
 * is deleted without revoking the attachments' object URLs: they moved with it.
 *
 * Tags of projects the new target does not have leave the text, and a toast with Undo says
 * so: Undo moves the draft back as it was. A non-empty draft already at the new target is
 * replaced only after a confirm; on its cancel nothing changes. An empty draft moves
 * nothing: the new target's own draft is shown as it is. Resolves false when nothing
 * happened (same target, busy, cancelled).
 */
export async function switchDraftTarget(from: ComposeTarget, to: ComposeTarget): Promise<boolean> {
  const fromKey = draftKey(from);
  const toKey = draftKey(to);
  if (fromKey === toKey || getDraft(fromKey).phase !== "idle") return false;
  const waiting = useComposeStore.getState().drafts[toKey];
  const members = targetDefaults(to).projects;
  if (isDraftEmpty(getDraft(fromKey)) && waiting && !isDraftEmpty(waiting)) {
    selectTarget(to);
    return true;
  }
  if (!isDraftEmpty(getDraft(fromKey)) && waiting && !isDraftEmpty(waiting)) {
    const yes = await requestConfirm({
      title: `Replace the draft in ${targetName(to)}?`,
      message: "What you typed there and did not send is lost.",
      confirmLabel: "Replace draft",
      centered: true,
    });
    if (!yes) return false;
  }
  const cur = getDraft(fromKey);
  if (cur.phase !== "idle") return false;
  const moved = movedDraft(cur, members);
  useComposeStore.setState((s) => {
    // The replaced draft's attachments go away with it.
    for (const a of s.drafts[toKey]?.attachments ?? []) revoke(a);
    const { [fromKey]: _moved, ...drafts } = s.drafts;
    return { drafts: { ...drafts, [toKey]: moved }, preview: null };
  });
  selectTarget(to);
  const title = droppedTitle(cur.text, moved.text);
  if (title) {
    sayTakenOut(toKey, title, () => {
      // Back where it was, unless a draft was started there since.
      if (!isDraftEmpty(getDraft(fromKey))) return;
      useComposeStore.setState((s) => {
        const { [toKey]: back, ...drafts } = s.drafts;
        // Its attachments as they are now: staged since, they keep their daemon paths.
        return { drafts: { ...drafts, [fromKey]: { ...cur, attachments: back?.attachments ?? cur.attachments } } };
      });
      selectTarget(from);
    });
  }
  return true;
}

/**
 * The window shell's compose tab moved to another target (its heading's picker): the same draft,
 * its text rewritten for the new target's projects (with the same toast and Undo as
 * switchDraftTarget when tags of projects that leave go), and the tab's params written: the
 * sidebar's draft row, a reload and the send all read them. An empty compose tab (no draft yet)
 * only takes the new params. Not select(): that would open or focus the space's empty composer
 * instead. False when nothing changed (the same target, a send on its way, refused).
 */
export async function retargetComposeTab(tabId: string, from: ComposeTarget, to: ComposeTarget): Promise<boolean> {
  const { draft, ...was } = from;
  const key = draftKey(from);
  if (draftKey(was) === draftKey(to) || to.kind === "like" || getDraft(key).phase !== "idle") return false;
  const members = targetDefaults(to).projects;
  const cur = getDraft(key);
  const moved = draft ? movedDraft(cur, members) : null;
  if (moved) useComposeStore.setState((s) => ({ drafts: { ...s.drafts, [key]: moved } }));
  try {
    // The daemon keeps the tab's draft param, and the draft's list entry takes the new params. In the
    // window's order (applyLayout): a write of this tab's params sent before it does not land after it.
    await applyLayout({ op: "set_tab_params", tab: tabId, params: composeTabParams(to) });
  } catch (err) {
    notify({ level: "error", title: "Could not move the draft", description: errorMessage(err) });
    return false;
  }
  const title = moved && droppedTitle(cur.text, moved.text);
  if (title) {
    sayTakenOut(key, title, () => {
      useComposeStore.setState((s) => ({ drafts: { ...s.drafts, [key]: { ...cur, attachments: s.drafts[key]?.attachments ?? cur.attachments } } }));
      applyLayout({ op: "set_tab_params", tab: tabId, params: composeTabParams(was) }).catch((err: unknown) => {
        notify({ level: "error", title: "Could not move the draft back", description: errorMessage(err) });
      });
    });
  }
  return true;
}

/** A compose tab's params for a target (stores/selectionBridge.ts composeSelectionOf reads them). */
function composeTabParams(t: ComposeTarget): Record<string, string> {
  switch (t.kind) {
    case "project":
      return { project: t.projectId };
    case "workspace":
      return { workspace: t.workspaceId };
    case "like":
      return { like: t.threadId };
    case "home":
      return {};
  }
}

/** "a", "a and b", "a, b and c". */
function listNames(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/** What moving the draft says when its text lost the tags of projects that leave it; null when it lost none. */
function droppedTitle(before: string, after: string): string | null {
  const kept = tagsByProject(after);
  return takenOutTitle(before, tagsByProject(before).filter((id) => !kept.includes(id)));
}

/** Shows a target's composer and focuses its prompt (no worktree side effect, unlike composeIn's path). */
function selectTarget(to: ComposeTarget): void {
  if (to.kind === "project") composeIn(to.projectId);
  else if (to.kind === "workspace") composeInWorkspace(to.workspaceId);
  else if (to.kind === "like") composeLike(to.threadId);
  else composeNoProject();
}

/**
 * Shows a target's composer with its draft as it stands. Not composeIn, which resets an
 * empty draft's set: a draft being put back has its set from its own snapshot.
 */
export function showComposer(to: ComposeTarget): void {
  const ui = useUiStore.getState();
  if (to.kind === "workspace") composeInWorkspace(to.workspaceId);
  else if (to.kind === "project") ui.select({ kind: "compose", projectId: to.projectId });
  else if (to.kind === "like") ui.select({ kind: "compose", projectId: useThreadsStore.getState().byId[to.threadId]?.projectId ?? "", likeThreadId: to.threadId });
  else ui.select({ kind: "compose", projectId: "", noProject: true });
}

/** The composer target a compose selection shows. */
export function composeTarget(sel: Extract<Selection, { kind: "compose" }>): ComposeTarget {
  if (sel.likeThreadId) return { kind: "like", threadId: sel.likeThreadId };
  if (sel.workspaceId) return { kind: "workspace", workspaceId: sel.workspaceId };
  return sel.noProject ? { kind: "home" } : { kind: "project", projectId: sel.projectId };
}

/**
 * The compose selection that shows a target (sendDraft's command context): a set's with
 * its primary project (none for the workspace's folder), a like draft's with its thread's.
 */
export function composeSelection(target: ComposeTarget, place: ThreadPlace): Selection {
  switch (target.kind) {
    case "project":
      return { kind: "compose", projectId: target.projectId };
    case "workspace":
      return { kind: "compose", projectId: place.kind === "set" && place.primary !== WORKSPACE_PRIMARY ? place.primary : "", workspaceId: target.workspaceId };
    case "like":
      return { kind: "compose", projectId: useThreadsStore.getState().byId[target.threadId]?.projectId ?? "", likeThreadId: target.threadId };
    case "home":
      return { kind: "compose", projectId: "", noProject: true };
  }
}

/** The listRefs calls in flight, by project: a picker opened twice in a row asks once. */
const refsInFlight = new Map<string, Promise<void>>();

/**
 * Loads a project's branches (git.branch.list; on each opening of a picker that lists them, the
 * previous list showing meanwhile).
 */
export function loadRefs(projectId: string): Promise<void> {
  const running = refsInFlight.get(projectId);
  if (running) return running;
  const prev = useComposeStore.getState().refs[projectId];
  const set = (r: RefsState) => {
    useComposeStore.setState((s) => ({ refs: { ...s.refs, [projectId]: r } }));
  };
  if (!prev || prev.status === "error") set({ status: "loading", branches: [], defaultBranch: "", error: null });
  const p = (async () => {
    try {
      const res = await listRefs(projectId);
      set({ status: "ready", branches: res.branches, defaultBranch: res.defaultBranch, error: null });
    } catch (err) {
      if (prev?.status === "ready") return;
      set({ status: "error", branches: [], defaultBranch: "", error: errorMessage(err) });
    } finally {
      refsInFlight.delete(projectId);
    }
  })();
  refsInFlight.set(projectId, p);
  return p;
}

/** Loads the branches of every project of `projectIds` in parallel (loadRefs). */
export async function loadBranches(projectIds: readonly string[]): Promise<void> {
  await Promise.all(projectIds.map((id) => loadRefs(id)));
}

/**
 * The worktree choice a draft's set starts in: its pick, else the setting (projectWorktree
 * for one project); in place for a set without a git project (lib/compose setWorkIn). An
 * existing branch picked for a set with a git project stays that branch.
 */
export function draftWorktree(set: Pick<ResolvedSet, "isSet" | "projectIds">, d: Pick<Draft, "worktree">): WorktreeChoice {
  if (set.isSet) {
    const projects = useProjectsStore.getState().byId;
    const hasGit = set.projectIds.some((id) => projects[id]?.git === true);
    if (hasGit && d.worktree?.kind === "branch") return d.worktree;
    return { kind: setWorkIn(d.worktree, useSettingsStore.getState().snapshot?.values[WORK_IN_SETTING_KEY], hasGit) === "new" ? "new" : "current" };
  }
  return d.worktree ?? projectWorktree(set.projectIds[0] ?? "");
}

/** Where a draft's thread would start now (null: nothing left to start it in, its projects or workspace gone). */
export function draftPlace(target: ComposeTarget, d: Draft): ThreadPlace | null {
  const projects = useProjectsStore.getState().byId;
  const set = draftSet(target, d);
  return threadPlace(
    { target, worktree: draftWorktree(set, d), base: d.base, set, likePrimary: d.primary ?? "" },
    {
      isGitProject: (id) => projects[id]?.git === true,
      hasWorktree: (projectId, path) => projects[projectId]?.worktrees.some((w) => w.path === path) ?? false,
      mainPath: mainCheckout,
      noGitCheckout: (projectId) => noGitCheckout(projects[projectId]),
    },
  );
}

function mainCheckout(projectId: string): string | undefined {
  return useProjectsStore.getState().byId[projectId]?.worktrees.find((w) => w.isMain)?.path;
}

/**
 * Where a project's new thread works until the user picks: threads.default_worktree
 * (lib/compose defaultWorktree). The composer resolves the same inputs with hooks; a pick
 * in the Work in picker is the draft's own (Draft.worktree) and changes no default.
 */
export function projectWorktree(projectId: string): ProjectWorktree {
  return defaultWorktree({
    setting: useSettingsStore.getState().snapshot?.values[WORK_IN_SETTING_KEY],
    mainPath: mainCheckout(projectId),
  });
}

/** The one checkout of a project without git (its main worktree, else its path); undefined for git or unknown. */
export function noGitCheckout(r: Pick<ProjectView, "git" | "path" | "worktrees"> | undefined): string | undefined {
  if (!r || r.git) return undefined;
  return r.worktrees.find((w) => w.isMain)?.path ?? r.path;
}

/**
 * Sends a draft: stages its attachments one by one, then invokes thread.new, which answers
 * as soon as the thread exists: its setup runs in the background and shows in the thread,
 * with the draft kept for the setup's Edit. On success the draft is cleared and the new
 * thread selected (the daemon's FocusThread intent usually got there first). What the daemon
 * refuses at once makes no thread: the draft stays, with the error. `shownHints` are the
 * collision hints the composer showed under its chips; the daemon's after-create hints that
 * repeat one of them are not toasted again (lib/collisionHints unshownHints). A background
 * setup's reply has none.
 */
export async function sendDraft(target: ComposeTarget, defaults: { model: string; effort: string }, shownHints: readonly string[] = [], opts: { composeTab?: string } = {}): Promise<boolean> {
  const key = draftKey(target);
  const d = getDraft(key);
  if (d.phase !== "idle" || isDraftEmpty(d)) return false;
  if (target.kind !== "home" && target.kind !== "like" && isSetEmpty(draftSet(target, d))) {
    updateDraft(key, { error: NO_SET });
    return false;
  }
  const pending = d.attachments.filter((a) => a.stagedPath === null || a.file === null);
  updateDraft(key, { phase: pending.length > 0 ? "attaching" : "starting", error: null, notice: null });
  try {
    if (!(await stageForSend(key))) {
      updateDraft(key, { phase: "idle" });
      return false;
    }
    updateDraft(key, { phase: "starting" });
    const cur = getDraft(key);
    const place = draftPlace(target, cur);
    if (!place) throw new Error(target.kind === "workspace" ? "This workspace no longer exists." : "None of these projects is registered any more.");
    // An empty project list with a workspace is the workspace's members to the daemon:
    // only a workspace that has none may go without projects.
    if (place.kind === "set" && place.projectIds.length === 0 && (useWorkspacesStore.getState().byId[place.workspaceId]?.members.length ?? 0) > 0) throw new Error(NO_SET);
    const staged = new Map(cur.attachments.map((a) => [a.id, a]));
    const sent = cur.attachments.filter((a) => a.stagedPath !== null);
    const attachments = sent.map((a) => a.stagedPath ?? "");
    const cite = prepareCitations(cur.text, (id) => findCitation(key, id), attachments);
    const text = projectPrompt(
      cur.text,
      (id) => {
        const a = staged.get(id);
        return a?.stagedPath ? { name: a.name, ref: a.stagedPath, kind: a.kind } : undefined;
      },
      cite,
    );
    if (!text.trim() && sent.length === 0) throw new Error(NOTHING_TO_SEND);
    const args = threadArgs(
      place,
      {
        text,
        composerText: sentComposerText(cur.text, (id) => sent.findIndex((a) => a.id === id), cite),
        model: cur.model ?? defaults.model,
        effort: cur.effort ?? defaults.effort,
        permission: cur.permission,
      },
      attachments,
    );
    // The thread opens at once and sets itself up in the background; this is what puts the draft back should the send be undone.
    args["background-setup"] = "true";
    const draftJson = setupDraftJson(target, cur);
    if (draftJson) args["draft-json"] = draftJson;
    // "New thread on this branch" is thread.new --like (the daemon copies the thread's set, branch, workspace and mode).
    const command = THREAD_COMMANDS.create;
    // In the window shell the thread's tab takes the place of the compose tab that sent, as the
    // composer names it (--compose), never what has the focus now that the attachments are staged.
    // A tab closed meanwhile is not named: the thread opens as any new one does.
    const composeTab = composeTabStill(opts.composeTab);
    if (composeTab) args.compose = composeTab;
    const res = await invokeConfirmed(command, args, getUiContext(composeSelection(target, place)));
    if (!res) {
      updateDraft(key, { phase: "idle" });
      return false;
    }
    clearDraft(key);
    // A sent draft ends: --compose ended it with its tab; one whose tab went did not.
    if (target.draft) void endSentDraft(target.draft, createdThreadId(res.resultJson) ?? "");
    // The daemon's collision hints (thread.new's warnings): never a refusal, said once
    // the thread exists; not again when the composer already showed the line.
    for (const w of unshownHints(res.warnings ?? [], shownHints)) notify({ level: "warning", title: "Thread started with a warning", description: w });
    const id = createdThreadId(res.resultJson);
    if (id) noteSentFrom(id, target);
    const ui = useUiStore.getState();
    // Replace the composer with the new thread unless the user has moved on.
    if (id && ui.selection.kind === "compose" && draftKey(composeTarget(ui.selection)) === key) ui.select({ kind: "thread", id }, { focusPrompt: true });
    return true;
  } catch (err) {
    const stale = refusedAttachments(key, err);
    updateDraft(key, { phase: "idle", error: stale === null ? sendErrorMessage(err) : stale || null });
    return false;
  } finally {
    void refreshCommands();
  }
}

/** The compose tab a send names, while the layout still holds it as a composer; "" otherwise. */
function composeTabStill(tabId: string | undefined): string {
  return tabId && useLayoutStore.getState().tabs[tabId]?.kind === "compose" ? tabId : "";
}

/** Whether some space lists a draft. */
function draftListed(id: string): boolean {
  return Object.values(useLayoutStore.getState().spaces).some((sp) => sp.drafts.some((d) => d.id === id));
}

/**
 * Ends a draft that was sent, once the layout has had the send's commit (the thread has a record,
 * or the draft is no longer listed), or after 2s: a draft still listed then (its tab was closed
 * before or during the send, so --compose did not end it) is discarded.
 */
async function endSentDraft(id: string, threadId: string): Promise<void> {
  const done = (l: { threads: Readonly<Record<string, unknown>> }) => !draftListed(id) || (threadId !== "" && threadId in l.threads);
  if (!done(useLayoutStore.getState())) {
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        stop();
        resolve();
      };
      const timer = setTimeout(finish, 2000);
      const stop = useLayoutStore.subscribe((l) => {
        if (done(l)) finish();
      });
    });
  }
  if (draftListed(id)) await runLayoutCommand("composer.draft.discard", { draft: id });
}
