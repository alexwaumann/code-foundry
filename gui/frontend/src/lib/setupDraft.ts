/**
 * The composer's draft as it travels with a thread through its setup
 * (docs/notes/instant-threads-4-composer.md): sending hands the daemon a snapshot it never
 * reads (CreateThreadRequest.draft_json), and the setup's Edit gets it back to fill the
 * composer again. Pure. Versioned, and read defensively: the daemon keeps it on a row across
 * restarts and updates, and a thread made by the CLI has none. The prompt never depends on
 * it: Discard also returns the first message as sent, which is what a snapshot without one
 * falls back to.
 *
 * The rules of what a draft's picks keep when it is put back (keptPlace, keptModel,
 * keptBranches) are here too: Edit and the window's stored drafts (shell/composerDrafts.ts)
 * share them.
 */
import type { Citation } from "./citation";
import { keptEffort, PERMISSION_CHOICES, type ComposePermission, type ComposeTarget, type WorktreeChoice } from "./compose";
import { currentModel } from "./models";
import { WORKSPACE_PRIMARY } from "./projectSet";
import { parsePrompt, serializePrompt, type PromptPiece } from "./prompt";
import type { SentMessage } from "./failedPrompt";

/** The snapshot format this GUI writes. A snapshot of another version is unreadable: `first` stands in. */
export const SETUP_DRAFT_VERSION = 1;

/** The daemon's cap on draft_json, in bytes (internal/store/thread setup.go MaxDraftJSON). */
export const MAX_DRAFT_JSON_BYTES = 1 << 20;

/** A staged attachment of a snapshot: `id` is the one the text's chips name. */
export interface SetupDraftAttachment {
  id: string;
  path: string;
  name: string;
  kind: "image" | "pdf";
  pages: number | null;
}

/** What restores a draft. */
export interface SetupDraft {
  v: typeof SETUP_DRAFT_VERSION;
  target: ComposeTarget;
  /** The prompt with its tags as tokens; null when it was left out to fit the cap (Discard's `first` has it). */
  text: string | null;
  attachments: readonly SetupDraftAttachment[];
  citations: Readonly<Record<string, Citation>>;
  model: string | null;
  effort: string | null;
  permission: ComposePermission | null;
  worktree: WorktreeChoice | null;
  base: string | null;
  projects: readonly string[] | null;
  workspace: string | null;
  primary: string | null;
}

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * The snapshot as draft_json. Over the cap the prompt and the citations go, which is what
 * makes one large, and Discard's `first` brings the prompt back; what is left is the
 * options. "" if even that does not fit: the send must not fail on it.
 */
export function encodeSetupDraft(d: SetupDraft, cap = MAX_DRAFT_JSON_BYTES): string {
  const whole = JSON.stringify(d);
  if (byteLength(whole) <= cap) return whole;
  const lean = JSON.stringify({ ...d, text: null, citations: {} } satisfies SetupDraft);
  return byteLength(lean) <= cap ? lean : "";
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function stringOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function targetOf(v: unknown): ComposeTarget | null {
  if (!isRecord(v)) return null;
  if (v.kind === "project" && typeof v.projectId === "string" && v.projectId) return { kind: "project", projectId: v.projectId };
  if (v.kind === "workspace" && typeof v.workspaceId === "string" && v.workspaceId) return { kind: "workspace", workspaceId: v.workspaceId };
  if (v.kind === "like" && typeof v.threadId === "string" && v.threadId) return { kind: "like", threadId: v.threadId };
  return v.kind === "home" ? { kind: "home" } : null;
}

function worktreeOf(v: unknown): WorktreeChoice | null {
  if (!isRecord(v)) return null;
  if (v.kind === "new" || v.kind === "current") return { kind: v.kind };
  if (v.kind === "branch" && typeof v.name === "string" && v.name) return { kind: "branch", name: v.name };
  if (v.kind === "existing" && typeof v.path === "string" && v.path) return { kind: "existing", path: v.path };
  return null;
}

function attachmentsOf(v: unknown): SetupDraftAttachment[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((a: unknown): SetupDraftAttachment[] => {
    if (!isRecord(a) || typeof a.path !== "string" || !a.path || typeof a.id !== "string") return [];
    return [{ id: a.id, path: a.path, name: typeof a.name === "string" ? a.name : "", kind: a.kind === "pdf" ? "pdf" : "image", pages: typeof a.pages === "number" ? a.pages : null }];
  });
}

function citationsOf(v: unknown): Record<string, Citation> {
  if (!isRecord(v)) return {};
  return Object.fromEntries(Object.entries(v).filter((e): e is [string, Citation] => isRecord(e[1]) && e[1].id === e[0] && typeof e[1].text === "string"));
}

/**
 * The choices a draft carries beside its text (its pickers): a snapshot's, and those the window
 * keeps for a draft across a restart (shell/composerDrafts.ts). null: not picked, the default.
 */
export type DraftPicks = Pick<SetupDraft, "model" | "effort" | "permission" | "worktree" | "base" | "projects" | "workspace" | "primary">;

/** Where a draft's thread runs, of its picks: what keptPlace checks. */
export type PlacePicks = Pick<DraftPicks, "worktree" | "base" | "projects" | "workspace" | "primary">;

/** The picks of a stored object; a field that makes no sense reads as not set. */
export function parsePicks(v: Record<string, unknown>): DraftPicks {
  return {
    model: stringOrNull(v.model),
    effort: keptEffort(stringOrNull(v.effort)),
    permission: PERMISSION_CHOICES.find((p) => p.value === v.permission)?.value ?? null,
    worktree: worktreeOf(v.worktree),
    base: stringOrNull(v.base),
    projects: Array.isArray(v.projects) ? v.projects.filter((p): p is string => typeof p === "string") : null,
    workspace: stringOrNull(v.workspace),
    primary: stringOrNull(v.primary),
  };
}

/** A draft_json back; null when there is none or it cannot be read. A field that makes no sense reads as not set. */
export function parseSetupDraft(json: string): SetupDraft | null {
  if (!json) return null;
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(v) || v.v !== SETUP_DRAFT_VERSION) return null;
  const target = targetOf(v.target);
  if (!target) return null;
  return {
    v: SETUP_DRAFT_VERSION,
    target,
    text: stringOrNull(v.text),
    attachments: attachmentsOf(v.attachments),
    citations: citationsOf(v.citations),
    ...parsePicks(v),
  };
}

/** The projects and workspaces there are now: what a draft put back is checked against (keptPlace). */
export interface PlaceWorld {
  projects: Readonly<Record<string, { worktrees: readonly { path: string }[] }>>;
  workspaces: Readonly<Record<string, unknown>>;
}

/**
 * A draft's place picks, kept to what still exists: a removed project leaves the set (and the
 * base it shared goes), a removed workspace leaves no workspace (""), a worktree no longer on
 * disk and a primary no longer in the set go back to the default. A pick not made (null) stays
 * null. Call it only once both lists are in: before, everything looks gone.
 */
export function keptPlace(p: PlacePicks, world: PlaceWorld): PlacePicks {
  const { projects, workspaces } = world;
  const kept = p.projects?.filter((id) => id in projects) ?? null;
  const workspace = p.workspace && !(p.workspace in workspaces) ? "" : p.workspace;
  const worktree = p.worktree;
  const onDisk = worktree?.kind !== "existing" || Object.values(projects).some((r) => r.worktrees.some((w) => w.path === worktree.path));
  const primary = p.primary;
  const primaryKept = primary === null || primary === WORKSPACE_PRIMARY ? workspace !== "" || primary === null : (kept ?? []).includes(primary) || primary in projects;
  return { worktree: onDisk ? worktree : null, base: kept?.length === p.projects?.length ? p.base : null, projects: kept, workspace, primary: primaryKept ? primary : null };
}

/** A picked model (a retired one as its replacement), or null when it is not one of the models offered. */
export function keptModel(model: string | null, offered: readonly { value: string }[], replaced: Readonly<Record<string, string>> = {}): string | null {
  const m = model === null ? null : currentModel(replaced, model);
  return m !== null && !offered.some((c) => c.value === m) ? null : m;
}

/** A git project's branches (ListRefs); null when they could not be listed. */
export type BranchList = { branches: readonly string[]; defaultBranch: string } | null;

/**
 * A draft's branch picks, kept to the branches its set's git projects have now (one list per
 * git project): Branch from goes back to the default branches unless every one has it, and an
 * existing branch picked in Work in goes back to the default unless one has it. When a list
 * could not be read nothing is known to be gone, and both stay.
 */
export function keptBranches(p: Pick<DraftPicks, "worktree" | "base">, lists: readonly BranchList[]): Pick<DraftPicks, "worktree" | "base"> {
  if (lists.length === 0 || lists.some((l) => l === null)) return p;
  const has = (l: BranchList, b: string) => l !== null && (l.defaultBranch === b || l.branches.includes(b));
  const wt = p.worktree;
  return {
    base: p.base !== null && !lists.every((l) => has(l, p.base ?? "")) ? null : p.base,
    worktree: wt?.kind === "branch" && !lists.some((l) => has(l, wt.name)) ? null : wt,
  };
}

/** The draft's text with each attachment chip pointing at idOf(its id); a chip whose attachment did not come back goes. */
export function remapAttachmentChips(text: string, idOf: (id: string) => string | undefined): string {
  const lines = parsePrompt(text).map((line) =>
    line.flatMap((p): PromptPiece[] => {
      if (p.kind !== "tag" || p.tagKind !== "image") return [p];
      const id = idOf(p.id);
      return id === undefined ? [] : [{ ...p, id }];
    }),
  );
  return serializePrompt(lines);
}

/** thread.setup.discard's result. */
export interface DiscardedSetup {
  draftJson: string;
  /** Why the setup failed; "" after a cancel. */
  error: string;
  first: SentMessage | null;
  queued: readonly SentMessage[];
  keptWorktrees: readonly string[];
}

function sentOf(v: unknown): SentMessage | null {
  if (!isRecord(v)) return null;
  const attachments = Array.isArray(v.attachments) ? v.attachments.filter((a): a is string => typeof a === "string") : [];
  return { text: typeof v.text === "string" ? v.text : "", composerText: typeof v.composerText === "string" ? v.composerText : "", attachments };
}

/** thread.setup.discard's result JSON; a result that cannot be read gives nothing back rather than failing the Edit. */
export function parseDiscardedSetup(json: string): DiscardedSetup {
  let v: unknown = null;
  try {
    v = JSON.parse(json || "null");
  } catch {
    // Nothing to read: the caller says the prompt is gone.
  }
  const r = isRecord(v) ? v : {};
  return {
    draftJson: typeof r.draftJson === "string" ? r.draftJson : "",
    error: typeof r.error === "string" ? r.error : "",
    first: sentOf(r.first),
    queued: Array.isArray(r.queued) ? r.queued.flatMap((q) => sentOf(q) ?? []) : [],
    keptWorktrees: Array.isArray(r.keptWorktrees) ? r.keptWorktrees.filter((p): p is string => typeof p === "string") : [],
  };
}
