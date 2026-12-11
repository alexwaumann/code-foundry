import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowUp, FolderGit2, Gauge, GitBranch, GitCommitHorizontal, Loader2, Paperclip, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { AttachmentPreview } from "./AttachmentPreview";
import { ImageTile, PdfTile } from "./attachmentFaces";
import { attachLabel, useHostFiles } from "./useHostFiles";
import { BranchIndicator } from "./BranchIndicator";
import { CollisionBanner, CollisionTip } from "./CollisionBanner";
import { ClaudeMarkBrand } from "@/components/icons/ClaudeMark";
import { ComposerPicker } from "./ComposerPicker";
import { placementCheckouts, usePlacement, usePlacementPickers, usePrimaryPicker, useProjectNames } from "./placement";
import { CompletionCard } from "./CompletionCard";
import { cycleStops } from "./cycleStops";
import { DictationMic, DictationNote } from "./DictationMic";
import { useComposerDictation } from "./useComposerDictation";
import { PromptHistoryCard } from "./PromptHistoryCard";
import { usePromptPicker } from "./usePromptHistory";
import { MemberChips, type MemberChipModel } from "./MemberChips";
import { PlaceLine, SetMark } from "./PlaceLine";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { PromptEditor, type EditorTrigger, type PromptEditorHandle } from "./PromptEditor";
import { TagMultiProjectContext } from "./tagContext";
import { useCollisions } from "./useCollisions";
import { useCompletion, useFileSource, useSkillSource, type CompletionSource } from "./useCompletion";
import { useMentionSource, useProjectSlugs, usePrSource } from "./useRefSources";
import { NoGitBadge } from "@/components/projects/NoGitBadge";
import { useThreadCheckouts } from "@/components/thread/useThreadCheckouts";
import { ATTACHMENT_MIME_TYPES } from "@/api/threads";
import { paneServesFocusNow, useShellPane } from "@/shell/paneContext";
import { Backdrop } from "@/components/backdrop/Backdrop";
import { Tip } from "@/components/ui/tooltip";
import { DragBand } from "@/components/window/DragBand";
import { hintLine, mainCheckout, threadCheckouts, type HintProject } from "@/lib/collisionHints";
import {
  choiceLabel,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  draftKey as keyOf,
  EFFORT_CHOICES,
  previewLabel,
  PERMISSION_CHOICES,
  pickDefault,
  PROJECT_FOLDER,
  PROJECT_FOLDERS,
  type ComposePermission,
  type ComposeTarget,
  type WorktreeChoice,
} from "@/lib/compose";
import { skillSources, skillSourcesKey, type TriggerChar } from "@/lib/completion";
import { LISTENING_PLACEHOLDER } from "@/lib/dictation";
import { byName, resolveSet, setName, WORKSPACE_PRIMARY, type ResolvedSet } from "@/lib/projectSet";
import { NO_PROJECT } from "@/lib/threadRow";
import { formatAttachmentSize, isReferenced } from "@/lib/prompt";
import { cn } from "@/lib/utils";
import {
  addAttachments,
  convertGoneLikeDraft,
  getDraft,
  isDraftEmpty,
  isSetEmpty,
  noteLikeSource,
  openPreview,
  removeAttachment,
  sendDraft,
  setPrimary,
  updateDraft,
  useDraft,
  useDraftAttachmentBytes,
  type DraftAttachment,
  type DraftPhase,
} from "@/stores/compose";
import { requestConfirm } from "@/stores/confirm";
import { useProjectsStore } from "@/stores/projects";
import { useModelChoices, useSettingValue } from "@/stores/settings";
import { loadBuiltinCommands } from "@/stores/builtinCommands";
import { loadSkills } from "@/stores/skills";
import { useThreadsStore } from "@/stores/threads";
import { HOME, projectPage, useUiStore, workspacePage } from "@/stores/ui";
import { loadWelcomePage, prefillWelcome, useWelcome, useWelcomeStore } from "@/stores/welcome";
import { useWorkspacesStore } from "@/stores/workspaces";

const SEP = "\u0001";

/**
 * What starts a completion in the prompt: "/" for skills, "@" for threads and files, "#" for
 * pull requests. Without a project too: "@" then lists threads only (files would come from
 * the home directory, which is never indexed), and "#" every repository's pull requests.
 */
const TRIGGERS: readonly TriggerChar[] = ["/", "@", "#"];
const NO_TRIGGERS: readonly TriggerChar[] = [];

/** Model and effort the composer starts with: the settings defaults, else the registry's (Sonnet 5.5, medium). */
function useDefaults(): { model: string; effort: string } {
  const model = pickDefault(useModelChoices(), useSettingValue("threads.default_model"), DEFAULT_MODEL);
  const effort = pickDefault(EFFORT_CHOICES, useSettingValue("threads.default_effort"), DEFAULT_EFFORT);
  return useMemo(() => ({ model, effort }), [model, effort]);
}

/** What the send button says while busy: new worktrees (one per git project of a set), or starting. */
function phaseText(phase: DraftPhase, newWorktrees: number): string {
  if (phase === "attaching") return "Attaching files…";
  if (newWorktrees > 1) return "Creating worktrees…";
  return newWorktrees === 1 ? "Creating worktree…" : "Starting Claude…";
}

/**
 * A draft's set (lib/projectSet resolveSet) from narrow selectors: the draft's picks, the
 * registered project ids, and the referenced (and the target's) workspace's members and
 * default primary. Its workspace's name too.
 */
function useDraftSet(target: ComposeTarget, key: string): { set: ResolvedSet; workspaceName: string } {
  const projects = useDraft(key, "projects");
  const workspace = useDraft(key, "workspace");
  const primary = useDraft(key, "primary");
  const known = useProjectsStore(useShallow((s) => s.order));
  const targetWs = target.kind === "workspace" ? target.workspaceId : "";
  const wsId = workspace ?? targetWs;
  const wsKey = useWorkspacesStore(
    useShallow((s) => {
      const w = s.byId[wsId];
      return w ? [w.name, w.defaultPrimary ?? "", ...w.members.map((m) => m.projectId)] : [];
    }),
  );
  const targetMembers = useWorkspacesStore(useShallow((s) => (targetWs ? (s.byId[targetWs]?.members ?? []).map((m) => m.projectId) : [])));
  return useMemo(() => {
    const [name = "", defaultPrimary = "", ...members] = wsKey;
    const defaults = target.kind === "project" ? { projects: [target.projectId], workspace: "" } : target.kind === "workspace" ? { projects: targetMembers, workspace: targetWs } : { projects: [], workspace: "" };
    const set = resolveSet({ projects, workspace, primary }, defaults, {
      known: (id) => known.includes(id),
      workspace: (id) => (id === wsId && wsKey.length > 0 ? { members, defaultPrimary } : undefined),
    });
    return { set, workspaceName: name };
  }, [target, projects, workspace, primary, known, wsId, wsKey, targetMembers, targetWs]);
}

/** The chips of a set: one per project by id, by name only (the Work in and Run in pickers say the rest). */
function setChips(projectIds: readonly string[], removable: boolean): MemberChipModel[] {
  return projectIds.map((projectId) => ({ projectId, removable }));
}

/**
 * The like draft's thread ("New thread on this branch"): its set (primary first for "/"
 * and "@"), the checkout of each, its branch, mode, workspace and own primary.
 */
function useLikeSource(threadId: string) {
  const { projectIds, paths } = useThreadCheckouts(threadId);
  const ids = useThreadsStore(useShallow((s) => s.byId[threadId]?.projectIds ?? []));
  const branch = useThreadsStore((s) => s.byId[threadId]?.branch ?? "");
  const worktreeMode = useThreadsStore((s) => s.byId[threadId]?.createdWorktree ?? false);
  const workspaceId = useThreadsStore((s) => s.byId[threadId]?.workspaceId ?? "");
  const workspaceName = useWorkspacesStore((s) => (workspaceId ? (s.byId[workspaceId]?.name ?? "") : ""));
  const projectId = useThreadsStore((s) => s.byId[threadId]?.projectId ?? "");
  const name = useThreadsStore((s) => s.byId[threadId]?.name ?? "");
  const own = projectId || (workspaceId ? WORKSPACE_PRIMARY : "");
  return { projectIds, sorted: ids, paths, branch, worktreeMode, workspaceId, workspaceName, own, name };
}

/**
 * The like composer's heading name for a thread in place: its workspace's name, else its
 * project's (or "N projects"; lib/projectSet setName). "" for an unknown thread.
 */
function useLikePlace(threadId: string): string {
  const ids = useThreadsStore(useShallow((s) => s.byId[threadId]?.projectIds ?? []));
  const workspaceId = useThreadsStore((s) => s.byId[threadId]?.workspaceId ?? "");
  const wsName = useWorkspacesStore((s) => (workspaceId ? (s.byId[workspaceId]?.name ?? "") : ""));
  const names = useProjectNames(ids);
  return setName({ projectIds: ids, workspaceId: wsName ? workspaceId : "" }, wsName, names);
}

/** The place box's text while the draft has no set (every project of its workspace taken out). */
const PICK_A_PROJECT = "Pick a project";

/**
 * Removes an attachment from the draft. Still referenced by a chip in the text: asks
 * first, then removes the attachment and every reference; unreferenced: removes it at once.
 */
async function removeWithConfirm(key: string, a: DraftAttachment, refocus: () => void): Promise<void> {
  if (isReferenced(getDraft(key).text, a.id)) {
    const yes = await requestConfirm({
      title: `Remove ${a.name} from the message?`,
      message: "It is referenced in your text; removing it also removes every reference.",
      confirmLabel: "Remove",
      centered: true,
    });
    if (!yes) return;
  }
  removeAttachment(key, a.id);
  refocus();
}

/** What the composers' file pickers offer: the accepted types, and any file named .pdf. */
export const ATTACHMENT_ACCEPT = `image/*,${ATTACHMENT_MIME_TYPES.join(",")},.pdf`;


/** A draft's attachment tiles (preview on click, × to remove); also a thread's follow-up composer's. */
export function Attachments({ draftKey, disabled, refocus }: { draftKey: string; disabled: boolean; refocus: () => void }) {
  const attachments = useDraft(draftKey, "attachments");
  // Put back after a restart: the bytes come from the daemon while the tiles are on screen.
  useDraftAttachmentBytes(draftKey);
  if (attachments.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2 px-3 pt-3" aria-label="Attachments">
      {attachments.map((a) => (
        <li
          key={a.id}
          className="group relative size-16 overflow-hidden rounded-md border bg-cf-surface-sunken/40"
          data-testid="attachment"
          data-attachment-id={a.id}
          data-kind={a.kind}
          data-pages={a.pages ?? undefined}
        >
          <button
            type="button"
            aria-label={previewLabel(a.name, a.kind, a.pages, formatAttachmentSize(a.size))}
            aria-haspopup="dialog"
            data-testid="attachment-open"
            className="block size-full cursor-pointer rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-cf-focus/50 focus-visible:ring-inset"
            onClick={(e) => {
              openPreview(draftKey, a.id, e.currentTarget);
            }}
          >
            {a.kind === "pdf" ? <PdfTile thumb={a.thumb} /> : <ImageTile url={a.url} name={a.name} />}
          </button>
          <button
            type="button"
            disabled={disabled}
            aria-label={`Remove ${a.name}`}
            className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-black/70 text-white opacity-80 hover:opacity-100 focus-visible:opacity-100 disabled:hidden"
            onClick={() => {
              void removeWithConfirm(draftKey, a, refocus);
            }}
          >
            <X className="size-3" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function filesOf(list: FileList | null | undefined): File[] {
  return list ? Array.from(list) : [];
}

/** The send button with nothing to send: a neutral grey, not the faded accent. */
export const SEND_DISABLED = "disabled:bg-cf-surface-sunken disabled:text-cf-text-muted";


/**
 * The project chips (MemberChips) and the collision hints above the card. The card:
 * attachments, the prompt, the model/effort/permission pickers, attach and send; below it
 * the Work in picker (where the thread runs) with Branch from for a new branch, or the
 * chosen worktree's branch (read-only, not a Tab stop), on the left; the Run in picker for
 * a set (its primary: a project, or the workspace's folder) on the right, so it stays put
 * as Branch from comes and goes. Grid placement keeps the send button inside the card
 * while Tab goes textarea → pickers → send; the chips come before the prompt. Every
 * picker and chip button hands focus back to the prompt afterwards.
 *
 * A lone project (no workspace): a fresh copy, the project folder itself, or an existing
 * branch found by name below the two (the default from stores/compose projectWorktree; an
 * existing worktree by path from the sidebar's "+"). A set (several projects, or a
 * workspace): fresh copies on one new branch, every project's own checkout, or an
 * existing branch from any project's list. Branch from lists the branches every git
 * project has (ListRefs.branches, loaded when a picker opens) and applies to all of them.
 * A like draft ("New thread on this branch") shows what thread.new-like copies (the set,
 * branch, workspace and mode, read-only) and lets only the primary change.
 */
function ComposerCard({
  target,
  set,
  workspaceName,
  promptFocusRef,
  onTextChange,
  tabId,
}: {
  target: ComposeTarget;
  set: ResolvedSet;
  workspaceName: string;
  promptFocusRef: RefObject<() => void>;
  onTextChange?: (text: string) => void;
  tabId?: string;
}) {
  const draftKey = keyOf(target);
  const defaults = useDefaults();
  const modelChoices = useModelChoices();
  const modelGroups = useMemo(() => [{ options: modelChoices }], [modelChoices]);
  const text = useDraft(draftKey, "text");
  const hasAttachments = useDraft(draftKey, "attachments").length > 0;
  const model = useDraft(draftKey, "model") ?? defaults.model;
  const effort = useDraft(draftKey, "effort") ?? defaults.effort;
  const permission = useDraft(draftKey, "permission");
  const choice = useDraft(draftKey, "worktree");
  const baseChoice = useDraft(draftKey, "base");
  const primaryChoice = useDraft(draftKey, "primary");
  const phase = useDraft(draftKey, "phase");
  const error = useDraft(draftKey, "error");
  const notice = useDraft(draftKey, "notice");
  const focusSeq = useUiStore((s) => s.composerFocusSeq);
  const editorRef = useRef<PromptEditorHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  // The Work in list is open: only then are its branches checked with the daemon (as the card's Run in menu).
  const [workInOpen, setWorkInOpen] = useState(false);

  const busy = phase !== "idle";
  // No project: no worktree, base, branch or chips; "/" completes, "@" does not.
  const home = target.kind === "home";
  const like = target.kind === "like";
  const likeSrc = useLikeSource(like ? target.threadId : "");
  // Where the thread runs: the set's primary, or a like draft's pick over its thread's own.
  const primary = like ? (primaryChoice && (primaryChoice === likeSrc.own || likeSrc.sorted.includes(primaryChoice) || (primaryChoice === WORKSPACE_PRIMARY && likeSrc.workspaceId)) ? primaryChoice : likeSrc.own) : set.primary;
  const primaryProject = primary === WORKSPACE_PRIMARY ? "" : primary;
  // Work in, Branch from and Run in (placement.ts, shared with the move picker); a like
  // draft copies its thread's placement and no project has none.
  const placement = usePlacement(like || home ? null : set, choice);
  const { isSet, single, noGitPath, setGit, chosen, existingPath } = placement;
  // Every project of its workspace taken out: no set to send until one is picked.
  const empty = !home && !like && isSetEmpty(set);
  const worktree: WorktreeChoice = like ? (likeSrc.worktreeMode ? { kind: "new" } : { kind: "current" }) : placement.worktree;
  const newWorktrees = home || like || (worktree.kind !== "new" && worktree.kind !== "branch") ? 0 : isSet ? setGit : 1;
  const base = baseChoice ?? "";
  const canSend = !busy && !empty && (text.trim() !== "" || hasAttachments);
  const pickers = usePlacementPickers(placement, { base, workInOpen: workInOpen && !like && !home });
  // Branch from: new worktrees on a new branch, in a draft with a git project.
  const showBase = !like && pickers.base.show;
  const loadLists = pickers.loadLists;

  // "/" and "@": the set's projects (the primary first), each read from the checkout the
  // thread will see: a lone project's chosen worktree, a like draft's thread's checkouts,
  // else the main worktree (new worktrees start from it).
  const sourceIds = useMemo(() => {
    const ids = like ? likeSrc.sorted : set.projectIds;
    return primaryProject && ids.includes(primaryProject) ? [primaryProject, ...ids.filter((id) => id !== primaryProject)] : [...ids];
  }, [like, likeSrc.sorted, set.projectIds, primaryProject]);
  const sourcePaths = useMemo<Readonly<Record<string, string>>>(
    () => (like ? likeSrc.paths : single && existingPath ? { [single]: existingPath } : {}),
    [like, likeSrc.paths, single, existingPath],
  );
  const sources = useMemo(() => skillSources({ projectIds: sourceIds, paths: sourcePaths }), [sourceIds, sourcePaths]);
  // Loaded per list, not per array: a shell composer starting its draft gets an equal list anew.
  const sourcesKey = skillSourcesKey(sources);
  const latestSources = useRef(sources);
  useLayoutEffect(() => {
    latestSources.current = sources;
  });
  useEffect(() => {
    void loadSkills(latestSources.current);
  }, [sourcesKey]);
  // Claude Code's own commands, offered with the skills: no thread, so no list of Claude's.
  useEffect(() => {
    void loadBuiltinCommands();
  }, []);
  const primaryMain = useProjectsStore((s) => {
    const p = s.byId[primaryProject];
    return p ? mainCheckout(p) : "";
  });
  // Native drops and the native open panel (in the Wails host); the panel opens in the
  // checkout the thread will work in, the primary's main checkout for new worktrees, else home.
  const hostFiles = useHostFiles({ draftKey, editorRef, disabled: busy, startDir: existingPath || sourcePaths[primaryProject] || primaryMain || "" });
  const [trigger, setTrigger] = useState<EditorTrigger | null>(null);
  const skillSource = useSkillSource(trigger, sourcesKey, sourceIds);
  const fileSource = useFileSource(trigger, sources, sourceIds, primaryProject);
  const mentionSource = useMentionSource(trigger, home ? null : fileSource, "");
  const prSource = usePrSource(trigger, useProjectSlugs(sourceIds));
  const bySource: Record<TriggerChar, CompletionSource> = { "/": skillSource, "@": mentionSource, "#": prSource };
  const completion = useCompletion(trigger, setTrigger, bySource[trigger?.char ?? "/"], editorRef);
  // Previous prompts: Up in the empty prompt opens it in Project, the Work in set's (none
  // for No project: the threads without one); no This thread yet
  // (docs/notes/prompt-history-2-picker.md).
  const rootRef = useRef<HTMLDivElement>(null);
  // The mic (docs/notes/dictation-4-gui.md): phrases land at the prompt's caret.
  // Named by the composer, not its key: the first phrase in an empty New thread tab starts the
  // tab's draft, which changes the key, and a changed client id stops the session.
  const dictation = useComposerDictation({
    draftKey,
    clientKey: "compose",
    rootRef,
    primary: true,
    insert: (t) => editorRef.current?.insertDictated(t),
    setMarker: (on) => editorRef.current?.setDictationMarker(on),
  });
  const historyIds = like ? likeSrc.sorted : home ? null : set.projectIds;
  const historySource = useMemo(() => (historyIds ? { projectIds: historyIds } : {}), [historyIds]);
  const picker = usePromptPicker({
    draftKey,
    // The shell's draft id arriving with the first key is the same composer: its picker stays open.
    resetKey: keyOf({ ...target, draft: undefined }),
    editorRef,
    rootRef,
    threadId: "",
    source: historySource,
    canOpen: text.trim() === "" && !hasAttachments && trigger === null && completion.show === "none",
    blocked: busy,
  });

  // Focus on mount and on request (the picker, the sidebar "+"). Deferred a frame so the
  // closing palette dialog has released focus. On mount under an open dialog (the palette, opened
  // before the window first drew), the dialog keeps the keyboard; so does a text field that took
  // it within that frame (the top bar's "+" shows a new space's composer and opens its name field).
  // In the shell only the focused pane's composer takes it (the request is window-wide), read at
  // frame time, not from the pane's focused flag: a click in an unfocused composer focuses its
  // pane, and a re-run's deferred focus would close the popover that click opened.
  const paneId = useShellPane()?.paneId ?? null;
  const mountSeq = useRef(focusSeq);
  useEffect(() => {
    const onMount = focusSeq === mountSeq.current;
    const before = document.activeElement;
    const raf = requestAnimationFrame(() => {
      if (!paneServesFocusNow(paneId)) return;
      if (onMount && document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
      const now = document.activeElement;
      if (onMount && now !== before && (now instanceof HTMLInputElement || now instanceof HTMLTextAreaElement)) return;
      editorRef.current?.focus();
    });
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [focusSeq, paneId]);

  // Back to editable after a failed send: the prompt takes focus again.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy && paneServesFocusNow(paneId)) editorRef.current?.focus();
    wasBusy.current = busy;
  }, [busy, paneId]);

  // The collision hints: the checkouts this thread would share with another thread.
  const hintSetIds = like ? likeSrc.sorted : set.projectIds;
  const likeThreadId = like ? target.threadId : "";
  const likeKey = like ? [likeSrc.own, likeSrc.branch, likeSrc.worktreeMode ? "1" : ""].join(SEP) : "";
  const mine = useCallback(
    (projects: Readonly<Record<string, HintProject>>) => {
      if (home) return { checkouts: [], worktreeMode: false };
      if (likeThreadId) {
        const [own = "", branch = "", wt = ""] = likeKey.split(SEP);
        // The like thread's checkouts as it records them (useThreadCheckouts): the new thread shares them.
        const checkoutPaths = Object.entries(likeSrc.paths).map(([projectId, path]) => ({ projectId, path }));
        const t = { id: likeThreadId, name: "", projectId: own === WORKSPACE_PRIMARY ? "" : own, projectIds: hintSetIds, worktreePath: likeSrc.paths[own] ?? "", createdWorktree: wt === "1", branch, checkoutPaths, archived: false };
        return { checkouts: threadCheckouts(t, projects), worktreeMode: wt === "1" };
      }
      // An existing branch: a worktree thread on it (its listed worktrees are shared).
      return placementCheckouts(placement, hintSetIds, primary, projects);
    },
    [home, likeThreadId, likeKey, hintSetIds, likeSrc.paths, placement, primary],
  );
  const found = useCollisions(mine);
  // The banner's collisions in the daemon's words: the hints shown here are not toasted again after the create.
  const hints = useMemo(() => found.map(hintLine), [found]);
  // The pill's tooltip lists them all; each chip's, its project's.
  const collisionTip = useMemo(() => (found.length > 0 ? <CollisionTip list={found} /> : null), [found]);
  const chipWarnings = useMemo(() => Object.fromEntries(found.map((c) => [c.projectId, <CollisionTip key={c.projectId} list={[c]} />])), [found]);
  // "Use a new branch": a draft that can make worktrees and is not on a new branch already (a like draft's mode is its thread's).
  const canNewBranch = !like && !home && worktree.kind !== "new" && (isSet ? setGit > 0 : noGitPath === undefined);
  const toNewBranch = useCallback(() => {
    updateDraft(draftKey, { worktree: { kind: "new" } });
  }, [draftKey]);

  // What a send after a flush reads: the flushed phrase can start the tab's draft, so the target
  // to send from is the one rendered after it landed, not the one Send was pressed in.
  const latestSend = useRef({ target, defaults, hints, tabId });
  useLayoutEffect(() => {
    latestSend.current = { target, defaults, hints, tabId };
  });
  const send = () => {
    // Dictating: stop, let the last phrase land, then send what the prompt holds.
    if (dictation.phase) {
      if (!busy && !empty)
        void dictation.flush().then(() => {
          const l = latestSend.current;
          return sendDraft(l.target, l.defaults, l.hints, { composeTab: l.tabId });
        });
      return;
    }
    if (canSend) void sendDraft(target, defaults, hints, { composeTab: tabId });
  };

  /** Pasted, dropped or picked files: thumbnails, and chips at the caret. */
  const attach = (files: File[]) => {
    const added = addAttachments(draftKey, files);
    editorRef.current?.insertChips(added.map((a) => ({ id: a.id, name: a.name })));
  };
  const refocus = () => editorRef.current?.focus();
  // The heading's picker (outside the card) focuses the prompt through this, at once: a
  // deferred focus (focusComposer's) can land after the next popover opened and close it.
  useEffect(() => {
    promptFocusRef.current = refocus;
  });

  // Chips in display order: by name (the set is sent by id).
  const projectNames = useProjectNames(like ? likeSrc.sorted : set.projectIds);
  const chipIds = useMemo(() => byName(like ? likeSrc.sorted : set.projectIds, projectNames), [like, likeSrc.sorted, set.projectIds, projectNames]);
  const chips = useMemo<MemberChipModel[]>(
    () => (isSet || like ? setChips(chipIds, !like) : single ? [{ projectId: single, removable: false }] : []),
    [isSet, like, chipIds, single],
  );
  const worktreeText = like
    ? likeSrc.worktreeMode
      ? likeSrc.branch
        ? `On ${likeSrc.branch}`
        : "Its worktrees"
      : likeSrc.sorted.length > 1
        ? PROJECT_FOLDERS
        : PROJECT_FOLDER
    : pickers.workIn.text;
  const worktreeIcon = like ? (likeSrc.worktreeMode ? GitBranch : FolderGit2) : pickers.workIn.icon;

  // Run in (the primary): the set's, or a like draft's thread's.
  const likeSet = useMemo(() => ({ projectIds: likeSrc.sorted, workspaceId: likeSrc.workspaceId }), [likeSrc.sorted, likeSrc.workspaceId]);
  const primaryPicker = usePrimaryPicker(like ? likeSet : set, like ? likeSrc.workspaceName : workspaceName, primary);
  const showPrimary = (isSet || like) && primaryPicker.show;

  return (
    <div ref={rootRef} onBlur={picker.onBlur}>
      {!home && <MemberChips target={target} members={chips} workspaceId={like ? likeSrc.workspaceId : set.workspaceId} readOnly={like} warnings={chipWarnings} disabled={busy} focusPrompt={refocus} />}
      <CollisionBanner list={found} setSize={single ? 1 : hintSetIds.length} onNewBranch={canNewBranch ? toNewBranch : undefined} disabled={busy} />
      <div
        // isolate: the surface's backdrop-filter makes it a stacking context, which would
        // paint over the in-flow prompt and toolbar; -z-10 inside this context keeps it under them.
        // relative: the previous prompts card hangs over the card, out of flow.
        className="relative isolate grid grid-cols-[minmax(0,1fr)_auto]"
        data-testid="composer-card"
        data-dragging={dragging || undefined}
        // A native drop (Wails host) lands here by this id; the runtime marks the card
        // file-drop-target-active while a drag from the OS is over it.
        {...hostFiles.dropTarget}
        onDragOver={(e) => {
          if (busy || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDragging(false);
        }}
        onDrop={(e) => {
          setDragging(false);
          if (busy) return;
          const files = filesOf(e.dataTransfer.files);
          if (files.length === 0) return;
          e.preventDefault();
          attach(files);
        }}
      >
        {/* The card's surface, behind the prompt and its toolbar (rows 1–2). */}
        <div
          aria-hidden
          className={cn(
            // Translucent over the backdrop, frosted so the prompt stays readable.
            "-z-10 col-span-2 col-start-1 row-span-2 row-start-1 rounded-lg border shadow-sm backdrop-blur-xl transition-colors",
            dragging ? "border-cf-info/70 bg-cf-info/5" : "border-cf-border bg-cf-surface-raised/85 in-[.file-drop-target-active]:border-cf-info/70 in-[.file-drop-target-active]:bg-cf-info/5",
          )}
        />
        {/* data-chord-yield: cmd chords bound to commands (cmd+n's picker, cmd+j) reach the app from the prompt, as from a thread's (keys/bindings.ts). */}
        <div className="col-span-2 col-start-1 row-start-1 flex min-w-0 flex-col" data-chord-yield="">
          <Attachments draftKey={draftKey} disabled={busy} refocus={refocus} />
          <AttachmentPreview draftKey={draftKey} />
          <TagMultiProjectContext.Provider value={sourceIds.length > 1}>
            <PromptEditor
              handleRef={editorRef}
              draftKey={draftKey}
              value={text}
              disabled={busy}
              placeholder={picker.placeholder ?? (dictation.listening ? LISTENING_PLACEHOLDER : like ? "What's next on this branch…" : "Ask anything. @ files and threads, / skills and commands")}
              onChange={(t) => {
                updateDraft(draftKey, { text: t, error: null });
                onTextChange?.(t);
              }}
              onSubmit={send}
              onEscape={() => {
                if (dictation.onEscape()) return true;
                if (!isDraftEmpty(getDraft(draftKey))) return false;
                // Back where the composer came from: the thread for a like draft, the
                // workspace's or project's page; HOME (this composer on No project) when it
                // has no project at all.
                const ui = useUiStore.getState();
                if (target.kind === "like") ui.select({ kind: "thread", id: target.threadId });
                else ui.select(set.workspaceId ? workspacePage(set.workspaceId) : primaryProject ? projectPage(primaryProject) : HOME);
                return true;
              }}
              onPasteFiles={attach}
              onPreviewChip={(id, el) => openPreview(draftKey, id, el)}
              // The open picker filters on the text: no completion meanwhile.
              triggers={picker.card.open ? NO_TRIGGERS : TRIGGERS}
              onTrigger={completion.onTrigger}
              onCompletionKey={completion.onKey}
              completionAria={picker.aria ?? completion.aria}
              onKeyDown={picker.onKeyDown}
            />
          </TagMultiProjectContext.Provider>
        </div>
        <PromptHistoryCard picker={picker.card} above />
        <div className="col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-0.5 px-2 pb-2">
          <ComposerPicker
            label="Model"
            icon={ClaudeMarkBrand}
            text={choiceLabel(modelChoices, model)}
            value={model}
            groups={modelGroups}
            onChange={(v) => {
              updateDraft(draftKey, { model: v });
            }}
            disabled={busy}
            contentClassName="w-44"
            data-testid="composer-model"
          />
          <ComposerPicker
            label="Effort"
            icon={Gauge}
            text={choiceLabel(EFFORT_CHOICES, effort)}
            value={effort}
            groups={[{ options: EFFORT_CHOICES }]}
            onChange={(v) => {
              updateDraft(draftKey, { effort: v });
            }}
            disabled={busy}
            contentClassName="w-40"
            data-testid="composer-effort"
          />
          <ComposerPicker
            label="Permissions"
            icon={ShieldCheck}
            text={choiceLabel(PERMISSION_CHOICES, permission)}
            value={permission}
            groups={[{ options: PERMISSION_CHOICES.map((p) => ({ value: p.value, label: p.label, detail: p.hint })) }]}
            onChange={(v) => {
              updateDraft(draftKey, { permission: v as ComposePermission });
            }}
            disabled={busy}
            contentClassName="w-60"
            data-testid="composer-permission"
          />
          <div className="ml-auto flex items-center gap-0.5">
            <DictationMic dictation={dictation} disabled={busy} stop />
            {/* The span carries the tooltip while the button is disabled (no pointer events). */}
            <Tip label={attachLabel(hostFiles.hosted)}>
              <span className="flex">
                <button
                  type="button"
                  disabled={busy}
                  aria-label={attachLabel(hostFiles.hosted)}
                  data-compose-stop
                  data-testid="composer-attach"
                  className="flex size-7 items-center justify-center rounded-md text-cf-text-muted outline-none hover:bg-cf-control-hover hover:text-cf-text focus-visible:ring-[3px] focus-visible:ring-cf-focus/50 disabled:pointer-events-none disabled:opacity-50"
                  onClick={() => {
                    if (hostFiles.hosted) hostFiles.pick();
                    else fileRef.current?.click();
                  }}
                >
                  <Paperclip className="size-4" />
                </button>
              </span>
            </Tip>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept={ATTACHMENT_ACCEPT}
            multiple
            hidden
            data-testid="composer-file-input"
            onChange={(e) => {
              attach(filesOf(e.target.files));
              e.target.value = "";
            }}
          />
        </div>
        {/* empty:hidden: nothing to say, no row (the dictation line renders nothing most of the time). */}
        <div className="col-span-2 col-start-1 row-start-3 flex flex-col gap-1 px-2 pt-2 text-body empty:hidden">
          {error && (
            <p role="alert" className="text-cf-error-text" data-testid="composer-error">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="text-cf-warning-text" data-testid="composer-notice">
              {notice}
            </p>
          )}
          <DictationNote dictation={dictation} />
        </div>
        {/* relative: the completion card hangs under this row, out of flow (CompletionCard). */}
        <div className="relative col-span-2 col-start-1 row-start-4 flex flex-wrap items-center gap-0.5 px-1 pt-2" data-testid="composer-worktree-row">
          {/* No project (or an emptied set): no worktree, branch or base to pick. */}
          {!home && !empty && (
            <>
              {like ? (
                // What thread.new-like copies: read-only, not a Tab stop. A collision: the Work in pill's amber icon and tooltip.
                <Tip label={collisionTip}>
                  <div
                    role="note"
                    aria-label={`Work in: ${worktreeText}`}
                    data-testid="composer-like-mode"
                    data-warning={collisionTip ? "" : undefined}
                    // The editable pickers' role (Button xs: text-body-sm, medium); mono for a branch only.
                    className={cn(
                      "inline-flex h-6 max-w-64 min-w-0 shrink-0 cursor-default items-center gap-1 rounded-md bg-cf-surface-sunken/50 px-1.5 text-body-sm font-medium whitespace-nowrap select-none",
                      collisionTip && "bg-cf-warning/10",
                    )}
                  >
                    {(() => {
                      const Icon = worktreeIcon;
                      return <Icon className="size-3 shrink-0" aria-hidden />;
                    })()}
                    {likeSrc.worktreeMode && likeSrc.branch ? (
                      <span className="truncate">
                        On <span className="font-mono">{likeSrc.branch}</span>
                      </span>
                    ) : (
                      <span className="truncate">{worktreeText}</span>
                    )}
                    {collisionTip && <TriangleAlert className="size-3 shrink-0 text-cf-warning-text" aria-hidden />}
                  </div>
                </Tip>
              ) : (
                <ComposerPicker
                  label="Work in"
                  icon={worktreeIcon}
                  text={worktreeText}
                  value={pickers.workIn.value}
                  groups={pickers.workIn.groups}
                  onChange={(v) => {
                    const next = pickers.workIn.choiceOf(v);
                    // The pick is this draft's alone; the next draft starts from the setting again.
                    updateDraft(draftKey, { worktree: next });
                  }}
                  filterPlaceholder={pickers.workIn.hasBranchSearch ? "Find existing branch" : undefined}
                  onOpen={pickers.workIn.hasBranchSearch ? loadLists : undefined}
                  onOpenChange={setWorkInOpen}
                  disabled={busy}
                  contentClassName="w-90"
                  listClassName="max-h-96"
                  warning={collisionTip}
                  focusAfter={refocus}
                  data-testid="composer-worktree"
                />
              )}
              {!like && !isSet && (noGitPath !== undefined ? <NoGitBadge className="mx-1 h-6 rounded-md px-1.5 text-caption" /> : chosen && <BranchIndicator worktree={chosen} />)}
              {showBase && (
                <ComposerPicker
                  label="Branch from"
                  icon={GitCommitHorizontal}
                  text={pickers.base.text}
                  value={pickers.base.value}
                  groups={pickers.base.groups}
                  onChange={(v) => {
                    updateDraft(draftKey, { base: pickers.base.baseOf(v) });
                  }}
                  filterPlaceholder="Filter branches…"
                  onOpen={loadLists}
                  footer={pickers.base.footer}
                  focusAfter={refocus}
                  disabled={busy}
                  contentClassName="w-72"
                  data-testid="composer-base"
                />
              )}
              {showPrimary && (
                <ComposerPicker
                  label="Run in"
                  icon={primaryPicker.icon}
                  text={primaryPicker.text}
                  value={primary}
                  groups={primaryPicker.groups}
                  onChange={(v) => {
                    setPrimary(draftKey, v);
                  }}
                  focusAfter={refocus}
                  disabled={busy}
                  className="ml-auto"
                  contentClassName="w-64"
                  data-testid="composer-primary"
                />
              )}
              {isSet && setGit === 0 && (
                <p className="basis-full px-1 pt-1 text-caption text-cf-text-muted" data-testid="composer-nogit-note">
                  No git repository in this set: it runs in place
                </p>
              )}
            </>
          )}
          {empty && (
            <p className="px-1 text-caption text-cf-text-muted" data-testid="composer-empty-note">
              Pick a project or a workspace to start the thread in.
            </p>
          )}
          <CompletionCard completion={completion} />
        </div>
        <div className="col-start-2 row-start-2 flex items-end pr-2 pb-2">
          {/* Icon-only until it sends; the span carries the tooltip while it is disabled. */}
          <Tip label={busy ? null : empty ? "Pick a project first" : "Start thread"}>
            <span className="flex">
              <button
                type="button"
                disabled={!canSend && !(dictation.listening && !busy && !empty)}
                aria-label={busy ? phaseText(phase, newWorktrees) : "Start thread"}
                data-compose-stop
                data-testid="composer-send"
                data-phase={phase}
                className={cn(
                  "flex h-8 items-center justify-center gap-1.5 rounded-full bg-cf-accent text-cf-accent-foreground outline-none transition-all hover:bg-cf-accent/90 focus-visible:ring-[3px] focus-visible:ring-cf-focus/50 disabled:pointer-events-none",
                  busy ? "px-3 text-body-sm font-medium" : `w-8 ${SEND_DISABLED}`,
                )}
                onClick={send}
              >
                {busy ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    {phaseText(phase, newWorktrees)}
                  </>
                ) : (
                  <ArrowUp className="size-4" aria-hidden />
                )}
              </button>
            </span>
          </Tip>
        </div>
      </div>
    </div>
  );
}

/**
 * The new-thread composer for a project (and whatever the user adds to its set), a
 * workspace with workspaceId, no project with noProject, or "New thread on this branch"
 * with likeThreadId (Selection kind "compose").
 */
/**
 * `draftId`: the window shell's composer draft this is (its text has its own key, lib/compose
 * draftKey). `onTextChange`: the user changed the text (typing, a paste, a tag), not a prefill.
 * `tabId`: the compose tab it is drawn in, which its send names (thread.new --compose): the
 * thread's tab takes that tab's place, whatever has the focus when the send goes out.
 */
export function Composer({
  projectId,
  workspaceId,
  noProject = false,
  likeThreadId,
  draftId,
  onTextChange,
  tabId,
}: {
  projectId: string;
  workspaceId?: string;
  noProject?: boolean;
  likeThreadId?: string;
  draftId?: string;
  onTextChange?: (text: string) => void;
  tabId?: string;
}) {
  const target = useMemo<ComposeTarget>(() => {
    const t: ComposeTarget = likeThreadId ? { kind: "like", threadId: likeThreadId } : workspaceId ? { kind: "workspace", workspaceId } : noProject ? { kind: "home" } : { kind: "project", projectId };
    return draftId ? { ...t, draft: draftId } : t;
  }, [projectId, workspaceId, noProject, likeThreadId, draftId]);
  const key = keyOf(target);
  const { set, workspaceName } = useDraftSet(target, key);
  // Set by ComposerCard once the prompt is mounted; the place box and its line focus it at once.
  const promptFocus = useRef<() => void>(() => {});
  const focusPrompt = useCallback(() => {
    promptFocus.current();
  }, []);
  const names = useProjectNames(set.projectIds);
  const projectsLoaded = useProjectsStore((s) => s.loaded);
  const workspacesLoaded = useWorkspacesStore((s) => s.loaded);
  const threadsLoaded = useThreadsStore((s) => s.loaded);
  const likeKnown = useThreadsStore((s) => (likeThreadId ? likeThreadId in s.byId : false));
  const likeBranch = useThreadsStore((s) => (likeThreadId ? (s.byId[likeThreadId]?.branch ?? "") : ""));
  const likePlace = useLikePlace(likeThreadId ?? "");
  const workspaceGone = useWorkspacesStore((s) => (workspaceId ? !(workspaceId in s.byId) : false));
  const busy = useDraft(key, "phase") !== "idle";
  // A first run (no projects at all): the No project composer greets and prefills the
  // tutorial prompt (stores/welcome.ts, docs/notes/welcome-composer.md).
  const welcome = useWelcome() && target.kind === "home";
  const welcomePage = useWelcomeStore((s) => s.page);
  useEffect(() => {
    if (!welcome) return;
    if (welcomePage) prefillWelcome();
    else void loadWelcomePage();
  }, [welcome, welcomePage]);
  // Every project of its workspace taken out (stores/compose toggleDraftProject): the empty state.
  const picked = useDraft(key, "projects");
  const emptied = !likeThreadId && !noProject && !(workspaceId && workspaceGone) && picked !== null && isSetEmpty(set);
  let name: string | null;
  if (likeThreadId) name = likeKnown ? likePlace : null;
  else if (noProject) name = NO_PROJECT;
  else if (workspaceId && workspaceGone) name = null;
  else if (emptied) name = PICK_A_PROJECT;
  else name = set.projectIds.length === 0 && !set.workspaceId ? null : setName(set, workspaceName, names);

  // A like draft follows its thread: remembered while it shows, a plain draft once it is removed.
  const likeStamp = useThreadsStore((s) => {
    const t = likeThreadId ? s.byId[likeThreadId] : undefined;
    return t ? [t.name, t.projectId, t.workspaceId, t.projectIds.join(","), t.createdWorktree ? "1" : ""].join(SEP) : "";
  });
  useEffect(() => {
    if (!likeThreadId) return;
    if (likeStamp) noteLikeSource(likeThreadId);
    else if (threadsLoaded) convertGoneLikeDraft(likeThreadId);
  }, [likeThreadId, likeStamp, threadsLoaded]);
  const loaded = likeThreadId ? threadsLoaded : workspaceId ? workspacesLoaded : projectsLoaded;
  const gone = likeThreadId ? "This thread no longer exists." : workspaceId ? "This workspace no longer exists." : "This project is no longer registered.";
  return (
    // Centered in the pane both ways at any size: auto margins in a column flexbox center
    // the block and, unlike justify-center, fall back to 0 (scrollable from the top) when
    // the draft outgrows the pane.
    // The backdrop sits behind the scrolling section, so it stays put when a long draft scrolls.
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <Backdrop />
      <section className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto py-10" data-region="content" aria-label="New thread" data-testid="composer" data-like={likeThreadId || undefined}>
        {name === null ? (
          <p className="m-auto text-body text-cf-text-muted">{loaded ? gone : "Loading…"}</p>
        ) : (
          // The place box is the first composer Tab stop, then the line under it, the chips, the prompt…
          <div className="cf-thread-col m-auto" data-testid="composer-body" onKeyDown={cycleStops}>
            <h1 className={cn("text-center text-title", likeThreadId || welcome ? "mb-6" : "mb-3.5")} data-testid="composer-heading" data-welcome={welcome || undefined}>
              {likeThreadId ? (
                // "New thread on this branch": the set is the thread's; nothing to switch.
                // Worktree mode has the thread's branch; in place, the workspace's or the project's name.
                likeBranch ? (
                  <>
                    What&apos;s next on <span className="font-mono" data-testid="composer-like-branch">{likeBranch}</span>?
                  </>
                ) : (
                  <>
                    What&apos;s next in <span data-testid="composer-like-name">{name}</span>?
                  </>
                )
              ) : welcome ? (
                // Nothing to pick yet: no switcher.
                "Welcome to Code Foundry"
              ) : (
                "What should we work on?"
              )}
            </h1>
            {!likeThreadId && !welcome && (
              // The place: a box that opens the switcher, and one line under it (PlaceLine).
              <div className="mb-6 flex flex-col items-center gap-1.5" data-testid="composer-place">
                <ProjectSwitcher
                  target={target}
                  name={name}
                  mark={emptied ? undefined : <SetMark noProject={noProject} set={set} />}
                  placeholder={emptied}
                  set={set}
                  disabled={busy}
                  focusPrompt={focusPrompt}
                  tabId={tabId}
                />
                <PlaceLine target={target} disabled={busy} focusPrompt={focusPrompt} tabId={tabId} />
              </div>
            )}
            <ComposerCard target={target} set={set} workspaceName={workspaceName} promptFocusRef={promptFocus} onTextChange={onTextChange} tabId={tabId} />
          </div>
        )}
      </section>
      <DragBand />
    </div>
  );
}
