import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useServesFocusRequests } from "@/shell/paneContext";
import { ArrowUp, Loader2, Paperclip, Scan } from "lucide-react";
import type { ThreadPendingView } from "@/api/thread";
import { AttachmentPreview } from "@/components/compose/AttachmentPreview";
import { CompletionCard } from "@/components/compose/CompletionCard";
import { DictationMic, DictationNote } from "@/components/compose/DictationMic";
import { useComposerDictation } from "@/components/compose/useComposerDictation";
import { PromptHistoryCard } from "@/components/compose/PromptHistoryCard";
import { usePromptPicker } from "@/components/compose/usePromptHistory";
import { ATTACHMENT_ACCEPT, Attachments, SEND_DISABLED } from "@/components/compose/Composer";
import { cycleStops } from "@/components/compose/cycleStops";
import { ModelControls } from "@/components/compose/ModelControls";
import { PromptEditor, type EditorTrigger, type PromptEditorHandle } from "@/components/compose/PromptEditor";
import { TagMultiProjectContext } from "@/components/compose/tagContext";
import { attachLabel, useHostFiles } from "@/components/compose/useHostFiles";
import { useNoProjectThread } from "@/components/thread/useNoProject";
import { useThreadCheckouts } from "@/components/thread/useThreadCheckouts";
import { useCompletion, useFileSource, useSlashSource, type CompletionSource } from "@/components/compose/useCompletion";
import { useMentionSource, useProjectSlugs, usePrSource } from "@/components/compose/useRefSources";
import { Tip } from "@/components/ui/tooltip";
import { choiceLabel, EFFORT_CHOICES } from "@/lib/compose";
import { skillSources, skillSourcesKey, type TriggerChar } from "@/lib/completion";
import { LISTENING_PLACEHOLDER } from "@/lib/dictation";
import { focusRequestMark, keyboardMovedSince, keyboardPressedSince, outsideRequestMark } from "@/lib/focusMoves";
import { heldByModal } from "@/lib/modalFocus";
import type { EmberFocusTarget } from "@/lib/threadDraft";
import { setupUnfinished, setupWaitedFor } from "@/lib/threadSetup";

const PLACEHOLDER = "Reply or ask anything. @ files and threads, / skills and commands";
const BUSY_PLACEHOLDER = "Steer the agent mid-turn. @ files and threads, / skills and commands";
/** A setup in the background, or one that stopped: the daemon keeps what is sent for Claude. */
const SETUP_PLACEHOLDER = "Add to your message. It goes in once Claude starts.";
/** A setup its creator waits for: the daemon takes nothing, since its failure takes the thread too. */
const BLOCKING_PLACEHOLDER = "You can reply once Claude has started.";
import { cn } from "@/lib/utils";
import { addAttachments, draftLifetime, getDraft, openPreview, updateDraft, useDraft, type Draft } from "@/stores/compose";
import { useKeepPreviewOnDraft } from "@/shell/preview";
import { useThreadsStore } from "@/stores/threads";
import { loadBuiltinCommands } from "@/stores/builtinCommands";
import { useSkillsLoaded } from "@/stores/skills";
import { useSlashCommands } from "@/stores/thread";
import { learnCorrections } from "@/stores/dictationLearning";
import { interruptThread, sendThreadDraft, setThreadEffort, setThreadModel, setThreadPermission, threadDraftKey } from "@/stores/threadActions";
import { useUiStore } from "@/stores/ui";
import { registerCiteTarget } from "@/stores/cite";
import { useStagedTake } from "@/stores/composerStaged";
import { cancelSetup } from "@/stores/setupActions";
import { setAreaMode } from "./cite/regions";
import { ReferenceList } from "./cite/ReferenceList";
import { ColdCacheNote } from "./ColdCacheNote";
import { CompactChip } from "./CompactChip";
import { FailedPromptNote } from "./FailedPromptNote";
import { RetryNote } from "./RetryNote";
import { SetupNote } from "./SetupNote";
import { TranscriptDeletedNote } from "./TranscriptDeleted";
import { AskStrip } from "@/components/needs/AskStrip";
import { PendingPrompts } from "./PendingPrompt";
import { useArrowCue } from "./useArrowCue";

/** Staging and dispatch are one continuous send. Only the progress icon waits. */
function SendIcon({ sending }: { sending: boolean }) {
  const arrow = useArrowCue("send", sending);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!sending) return;
    const timer = setTimeout(() => {
      setSlow(true);
    }, 140);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [sending]);
  return sending && slow ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden /> : <ArrowUp ref={arrow} className="size-4" aria-hidden />;
}

/**
 * "/", "@" and "#", in a thread without a project too: "@" then lists other threads only
 * (files would come from its cwd, the home directory, which is never indexed), and "#"
 * every repository's pull requests.
 */
const TRIGGERS: readonly TriggerChar[] = ["/", "@", "#"];
const NO_TRIGGERS: readonly TriggerChar[] = [];

/**
 * The last ui promptFocusSeq a thread composer acted on. Module-level: selecting a thread
 * to type in bumps it before that thread's composer mounts, so a fresh composer still
 * sees the request as new.
 */
let handledPromptSeq = 0;

function hasFocusWithin(el: HTMLElement | null): boolean {
  return !!el && el.contains(document.activeElement);
}

/**
 * The thread's projects for "/" and "@": its set, the primary first, each read from the
 * checkout the thread has there (useThreadCheckouts); none without a project (only the
 * user's skills, and no "@").
 */
function useThreadSources(threadId: string) {
  const noProject = useNoProjectThread(threadId);
  const { projectIds, paths } = useThreadCheckouts(threadId);
  return useMemo(() => {
    if (noProject) return { noProject, projectIds: [], checkouts: [] };
    return { noProject, projectIds, checkouts: skillSources({ projectIds, paths }) };
  }, [noProject, projectIds, paths]);
}

/**
 * The follow-up composer floating over the bottom of the thread (variant A): the
 * new-thread composer's prompt editor with its "/" skills (the running process's slash
 * commands when it has reported them) and "@" files, image
 * and PDF attachments, attach, the model / reasoning / permission pill, Interrupt while Claude
 * works (the only Interrupt), and send. Pending requests sit in their own card above the editor.
 * Shift+Tab focuses the card. Escape does not interrupt (it stopped
 * turns by accident); only the Interrupt button does. An effort change restarts Claude,
 * after the turn when one runs. Ember Focus has one draft per originating request.
 */
export function ThreadComposer({
  threadId,
  pending,
  busy,
  placeholder,
  busyPlaceholder,
  focusRequests = true,
  askStrip = null,
  emberFocus,
  editorRef: paneEditor,
  scopeBar,
  focusUnavailable = false,
  onEscape,
  onEdit,
  onSent,
}: {
  threadId: string;
  pending: readonly ThreadPendingView[];
  busy: boolean;
  /** The empty prompt's text (default "Reply or ask anything. @ files and threads, / skills and commands"). */
  placeholder?: string | undefined;
  /** The empty prompt's text while Claude works (default "Steer the agent mid-turn. @ files and threads, / skills and commands"). */
  busyPlaceholder?: string | undefined;
  /** Whether focus requests for the content pane land here: the content pane's composer only, not an inline thread's. */
  focusRequests?: boolean;
  /** A shell pane too short for the full ask (shell/askStrip.ts): that pane's id, and the ask docks as one line (AskStrip). */
  askStrip?: string | null;
  emberFocus?: EmberFocusTarget | undefined;
  /** The pane can retain selections when switching between keyed composers. */
  editorRef?: RefObject<PromptEditorHandle | null>;
  /** The conversation's scope control, inside the card above the prompt. */
  scopeBar?: ReactNode;
  focusUnavailable?: boolean;
  onEscape?: (() => boolean) | undefined;
  /** The user changed the prompt, with keys, a paste, an input method or by voice. Not a draft that was restored, set or cleared. */
  onEdit?: ((text: string) => void) | undefined;
  /** A send went through: the message (`sent`, as it was in the draft) is on its way and the draft is cleared (the floating composer collapses on it). */
  onSent?: ((sent: Draft) => void) | undefined;
}) {
  const draftKey = threadDraftKey(threadId, emberFocus);
  // Writing to a preview tab's thread keeps its tab (shell/preview.ts).
  useKeepPreviewOnDraft(threadId, draftKey);
  // What composer.stage holds for the thread comes into the draft while a composer shows it.
  useStagedTake(threadId);
  const text = useDraft(draftKey, "text");
  const hasAttachments = useDraft(draftKey, "attachments").length > 0;
  const phase = useDraft(draftKey, "phase");
  const error = useDraft(draftKey, "error");
  const notice = useDraft(draftKey, "notice");
  const model = useThreadsStore((s) => s.byId[threadId]?.model ?? "");
  const effort = useThreadsStore((s) => s.byId[threadId]?.effort ?? "");
  const permission = useThreadsStore((s) => s.byId[threadId]?.permissionMode ?? "");
  const effortPending = useThreadsStore((s) => s.byId[threadId]?.effortPending ?? false);
  const sources = useThreadSources(threadId);
  const localEditor = useRef<PromptEditorHandle>(null);
  const editorRef = paneEditor ?? localEditor;
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [trigger, setTrigger] = useState<EditorTrigger | null>(null);
  // "/": Claude's own list for the thread (what "/name" runs); while there is none (Claude
  // never ran in it) the disk scan and Claude Code's own commands.
  const slashSource = useSlashSource(trigger, useSlashCommands(threadId), skillSourcesKey(sources.checkouts), sources.projectIds);
  const fileSource = useFileSource(trigger, sources.checkouts, sources.projectIds, sources.projectIds[0] ?? "");
  const mentionSource = useMentionSource(trigger, sources.noProject ? null : fileSource, threadId);
  const prSource = usePrSource(trigger, useProjectSlugs(sources.projectIds));
  const bySource: Record<TriggerChar, CompletionSource> = { "/": slashSource, "@": mentionSource, "#": prSource };
  const completion = useCompletion(trigger, setTrigger, bySource[trigger?.char ?? "/"], editorRef);
  const sending = phase !== "idle";
  // Native drops and the native open panel (in the Wails host); the panel opens in the
  // thread's checkout, else home (a thread without a project).
  const worktreePath = useThreadsStore((s) => s.byId[threadId]?.worktreePath ?? "");
  // Claude Code deleted the transcript: the thread cannot continue, so nothing is typed,
  // attached or sent; the card's note offers Archive and Remove (TranscriptDeleted.tsx).
  const transcriptMissing = useThreadsStore((s) => s.byId[threadId]?.transcriptMissing === true);
  // The daemon refuses a model, effort or permission change while a setup runs: spawn may be reading them.
  const settingUp = useThreadsStore((s) => s.byId[threadId]?.setup?.phase === "running");
  // Only a background setup takes messages and can be cancelled; the other is its creator's.
  const setupBlocks = useThreadsStore((s) => setupWaitedFor(s.byId[threadId]?.setup));
  const setupHoldsMessages = useThreadsStore((s) => setupUnfinished(s.byId[threadId]?.setup)) && !setupBlocks;
  const [cancelling, setCancelling] = useState(false);
  const inputOff = sending || transcriptMissing;
  const hostFiles = useHostFiles({ draftKey, editorRef, disabled: inputOff, startDir: worktreePath });
  // The daemon takes a message in any state but those two: a stopped thread starts on it.
  const canSend = !focusUnavailable && !inputOff && !setupBlocks && (text.trim() !== "" || hasAttachments);

  useSkillsLoaded(sources.checkouts, trigger?.char === "/");
  useEffect(() => {
    void loadBuiltinCommands();
  }, []);

  // The thread's cite layer inserts citations at the prompt's caret, the file finder an @ file
  // (⌘⏎).
  useEffect(
    () =>
      registerCiteTarget(draftKey, {
        insert: (id) => {
          editorRef.current?.insertCite(id);
        },
        insertTag: (tag) => {
          editorRef.current?.insertTagAtCaret(tag);
        },
        focus: () => {
          editorRef.current?.focusCollapsed();
        },
      }),
    [draftKey, editorRef],
  );

  // Focus requests land in the prompt: a thread selected to be typed in (ui
  // promptFocusSeq), the content asked for (a sheet closed, ui contentFocusSeq).
  // A composer that mounts with no request (Show worktree, a revealed shell) leaves the
  // keyboard where that put it.
  const focusSeq = useUiStore((s) => s.promptFocusSeq);
  const contentFocusSeq = useUiStore((s) => s.contentFocusSeq);
  const seenContent = useRef(contentFocusSeq);
  // Where the keyboard was when this composer first saw the request, and the request's mark
  // (lib/focusMoves.ts), kept across StrictMode's effect replay.
  const request = useRef<{ key: string; before: Element | null; mark: number; outside: number | null } | null>(null);
  // Settled a frame after mount: the editor (recreated by StrictMode's replay in dev) is
  // the one that stays, so a focus request can be served at once.
  const settled = useRef(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      settled.current = true;
    });
    return () => {
      cancelAnimationFrame(raf);
      settled.current = false;
    };
  }, []);
  const inRoot = (el: Element | null): boolean => el !== null && rootRef.current?.contains(el) === true;
  // In the window shell only the focused pane's thread takes a request (shell/paneContext.ts).
  const serves = useServesFocusRequests();
  useEffect(() => {
    if (!focusRequests || !serves) return;
    if (handledPromptSeq === focusSeq && seenContent.current === contentFocusSeq) return;
    const key = `${String(focusSeq)}:${String(contentFocusSeq)}`;
    if (request.current?.key !== key) request.current = { key, before: document.activeElement, mark: focusRequestMark(), outside: outsideRequestMark() };
    const { before, mark, outside } = request.current;
    // At once when the composer has settled (a key pressed right after must reach the
    // prompt, not the palette input closing over it), else on the next frame (a composer
    // just mounted: its editor may still be replaced).
    const attempt = (): boolean => {
      // Something took the keyboard meanwhile (another pane, the inline rename a
      // double-click on the sidebar row starts): leave it there.
      const now = document.activeElement;
      const elsewhere = now !== null && now !== document.body && !inRoot(now);
      if (elsewhere && now !== before) return true;
      // The user moved it after the request, before this composer mounted (under load a
      // composer keyed by thread mounts late), even back to where it was: leave it there. Not
      // when it is in what holds this composer (the pane's body), which hands it on to the prompt.
      if (elsewhere && !now.contains(rootRef.current) && keyboardMovedSince(mark)) return true;
      // A request from outside the window (a call that took the user's focus) that the user
      // overtook: a press since, even typing on where they were, keeps the keyboard there.
      if (outside !== null && keyboardPressedSince(outside)) return true;
      // A sidebar rename keeps it, even one that began before this request (F2 on a closed row
      // opens the thread and renames it in one go): its field had the keyboard already.
      if (useUiStore.getState().renamingThreadId !== null) return true;
      // A sheet or dialog over this pane has the keyboard, the request's own `before`
      // included (the palette ran a command that opened it, then asked the content): it stays there.
      if (heldByModal(now, rootRef.current)) return true;
      editorRef.current?.focus();
      return inRoot(document.activeElement);
    };
    const done = () => {
      handledPromptSeq = focusSeq;
      seenContent.current = contentFocusSeq;
    };
    if (settled.current && attempt()) {
      done();
      return;
    }
    const raf = requestAnimationFrame(() => {
      done();
      attempt();
    });
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [focusSeq, contentFocusSeq, threadId, focusRequests, serves, editorRef]);

  // The editor turns read-only while a send is in flight. Chromium drops its focus then;
  // WebKit keeps the element focused but no longer edits in it, and the editor's focus()
  // is a no-op on a focused view. So: note whether the composer had focus as the send
  // began (a layout effect, ahead of the editor's own effect that makes it read-only), and
  // once the draft is idle again blur and refocus the prompt, unless the user has moved on
  // to something else meanwhile.
  const rootRef = useRef<HTMLDivElement>(null);
  const focusedAtSend = useRef(false);
  // The mic: phrases land at the prompt's caret.
  const dictation = useComposerDictation({
    draftKey,
    rootRef,
    primary: focusRequests,
    threadId,
    insert: (t) => editorRef.current?.insertDictated(t),
    setMarker: (on) => editorRef.current?.setDictationMarker(on),
  });
  // Send is off with nothing to send, except while the mic listens.
  const sendOff = focusUnavailable || (!canSend && !(dictation.listening && !inputOff && !setupBlocks));
  useLayoutEffect(() => {
    if (sending) focusedAtSend.current ||= hasFocusWithin(rootRef.current);
  }, [sending]);
  useEffect(() => {
    if (sending || !focusedAtSend.current) return;
    focusedAtSend.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && !hasFocusWithin(rootRef.current)) return;
    if (active instanceof HTMLElement && active !== document.body) active.blur();
    editorRef.current?.focus();
  }, [sending, editorRef]);

  const sendNow = () => {
    const draft = getDraft(draftKey);
    learnCorrections(editorRef.current?.takeCorrections());
    return sendThreadDraft(threadId, emberFocus).then((sent) => {
      if (sent) onSent?.(draft);
    });
  };
  const send = () => {
    // Dictating: stop, let the last phrase land, then send what the prompt holds.
    if (focusUnavailable) return;
    if (dictation.phase) {
      if (!inputOff && !setupBlocks) {
        const current = draftLifetime(draftKey);
        void dictation.flush().then(() => current() ? sendNow() : undefined);
      }
      return;
    }
    if (canSend) void sendNow();
  };
  const attach = (files: File[]) => {
    if (transcriptMissing) return;
    const added = addAttachments(draftKey, files);
    editorRef.current?.insertChips(added.map((a) => ({ id: a.id, name: a.name })));
  };
  const refocus = () => editorRef.current?.focus();
  const editorEmpty = text.trim() === "" && !hasAttachments;
  const docked = pending.length > 0;
  // Previous prompts: Up in the empty prompt (no tags, attachments or open card) opens it,
  // in This thread.
  const historySource = useMemo(() => ({ threadId }), [threadId]);
  const picker = usePromptPicker({
    draftKey,
    editorRef,
    rootRef,
    threadId,
    source: historySource,
    canOpen: editorEmpty && trigger === null && completion.show === "none",
    blocked: inputOff || docked,
  });

  return (
    // data-chord-yield: cmd chords bound to commands (cmd+j, cmd+r) reach
    // the app from the prompt, as they did from a thread's terminal (keys/bindings.ts).
    <div className="relative" ref={rootRef} data-chord-yield="" onBlur={picker.onBlur} onKeyDown={cycleStops}>
      {docked && (askStrip !== null ? <AskStrip threadId={threadId} pending={pending} paneId={askStrip} /> : <PendingPrompts pending={pending} refocus={refocus} />)}
      <div
        className={cn("ccard", docked && "docked")}
        data-testid="thread-composer"
        data-dragging={dragging || undefined}
        // A native drop (Wails host) lands here by this id; the runtime marks the card
        // file-drop-target-active while a drag from the OS is over it (thread.css).
        {...hostFiles.dropTarget}
        onDragOver={(e) => {
          if (transcriptMissing || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDragging(false);
        }}
        onDrop={(e) => {
          setDragging(false);
          const files = Array.from(e.dataTransfer.files);
          if (files.length === 0) return;
          e.preventDefault();
          attach(files);
        }}
      >
        <SetupNote threadId={threadId} />
        <RetryNote threadId={threadId} />
        <FailedPromptNote threadId={threadId} draftKey={draftKey} pending={pending.length} focusEditor={() => editorRef.current?.focusCollapsed()} />
        {/* A cold cache means nothing once the conversation is gone. */}
        {transcriptMissing ? <TranscriptDeletedNote threadId={threadId} /> : <ColdCacheNote threadId={threadId} draftKey={draftKey} pending={pending.length} />}
        <div className="col-span-2 flex min-w-0 flex-col">
          <Attachments draftKey={draftKey} disabled={inputOff} refocus={refocus} />
          <AttachmentPreview draftKey={draftKey} />
          {scopeBar}
          {focusUnavailable && <p role="alert" className="px-3 pt-2 text-caption text-cf-warning-text">This request is unavailable. Your draft is saved.</p>}
          <TagMultiProjectContext.Provider value={sources.projectIds.length > 1}>
            <PromptEditor
              handleRef={editorRef}
              draftKey={draftKey}
              value={text}
              disabled={inputOff}
              placeholder={
                transcriptMissing
                  ? "Transcript deleted"
                  : (picker.placeholder ??
                    (dictation.listening
                      ? LISTENING_PLACEHOLDER
                      : setupBlocks
                        ? BLOCKING_PLACEHOLDER
                        : setupHoldsMessages
                          ? SETUP_PLACEHOLDER
                          : busy
                            ? (busyPlaceholder ?? BUSY_PLACEHOLDER)
                            : (placeholder ?? PLACEHOLDER)))
              }
              onChange={(t) => {
                updateDraft(draftKey, { text: t, error: null });
                onEdit?.(t);
              }}
              onSubmit={send}
              onEscape={() => dictation.onEscape() || (onEscape?.() ?? false)}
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
        <div className="@container/actions col-start-1 flex min-w-0 items-center gap-0.5 px-2 pb-2">
          {/* No tooltip while disabled: "Attach files" would not say why it cannot. */}
          <Tip label={inputOff ? null : attachLabel(hostFiles.hosted)}>
            <span className="flex shrink-0">
              <button
                type="button"
                disabled={inputOff}
                aria-label={attachLabel(hostFiles.hosted)}
                data-compose-stop
                data-testid="thread-attach"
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
          <Tip label="Cite an area · ⌥ click an element or ⌥ drag">
            <button type="button" aria-label="Cite an area" disabled={inputOff} data-compose-stop data-testid="cite-area" data-cite-tool aria-pressed="false"
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-cf-text-muted hover:bg-cf-control-hover hover:text-cf-text"
              onClick={e => {
                const pane = e.currentTarget.closest("[data-cite-pane]");
                if (pane) setAreaMode(pane, !pane.hasAttribute("data-citing"));
              }}
            >
              <Scan className="size-4" />
            </button>
          </Tip>
          <ReferenceList draftKey={draftKey} threadId={threadId} disabled={inputOff} text={text} />
          <DictationMic dictation={dictation} disabled={inputOff} stop />
          <CompactChip threadId={threadId} draftKey={draftKey} />
          <div className="ml-auto flex min-w-0 items-center gap-0.5">
            {/* Claude has no live effort switch: the daemon restarts it with --resume, after the turn when one runs. */}
            <ModelControls
              model={model}
              effort={effort}
              permission={permission}
              onModel={(v) => {
                if (v !== model) void setThreadModel(threadId, v);
              }}
              onEffort={(v) => {
                if (v !== effort) void setThreadEffort(threadId, v);
              }}
              onPermission={(v) => {
                if (v !== permission) void setThreadPermission(threadId, v);
              }}
              disabled={settingUp}
              focusAfter={refocus}
              data-testid="thread-controls"
            />
          </div>
          <input
            ref={fileRef}
            type="file"
            accept={ATTACHMENT_ACCEPT}
            multiple
            hidden
            data-testid="thread-file-input"
            onChange={(e) => {
              attach(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
        </div>
        <div className="col-start-2 flex items-end gap-1.5 pr-2 pb-2">
          {settingUp && !setupBlocks && (
            <button
              type="button"
              className="intr"
              disabled={cancelling}
              data-compose-stop
              data-testid="thread-setup-cancel"
              onClick={() => {
                setCancelling(true);
                void cancelSetup(threadId).finally(() => {
                  setCancelling(false);
                });
              }}
            >
              <i aria-hidden />
              Cancel
            </button>
          )}
          {busy && !settingUp && (
            <button
              type="button"
              className="intr"
              data-compose-stop
              data-testid="thread-interrupt"
              onClick={() => {
                void interruptThread(threadId);
              }}
            >
              <i aria-hidden />
              Interrupt
            </button>
          )}
          {/* No tooltip while disabled: "Send" would not say why it cannot. */}
          <Tip label={sendOff ? null : "Send"}>
            <span className="flex">
              <button
                type="button"
                disabled={sendOff}
                aria-label={phase === "attaching" ? "Attaching files…" : sending ? "Sending…" : emberFocus ? "Send reply to " + emberFocus.title : "Send"}
                aria-busy={sending}
                data-compose-stop
                data-testid="thread-send"
                data-phase={phase}
                className={`flex size-8 items-center justify-center rounded-full bg-cf-accent text-cf-accent-foreground outline-none motion-safe:transition-colors hover:bg-cf-accent/90 focus-visible:ring-[3px] focus-visible:ring-cf-focus/50 disabled:pointer-events-none ${SEND_DISABLED}`}
                // A click leaves the caret in the prompt, so it is focused again after the send.
                onMouseDown={(e) => {
                  e.preventDefault();
                }}
                onClick={send}
              >
                <SendIcon sending={sending} />
              </button>
            </span>
          </Tip>
        </div>
        <DictationNote dictation={dictation} className="col-span-2 px-4 pb-2" />
        {effortPending && (
          <p className="col-span-2 px-4 pb-2 text-caption" role="status" data-testid="thread-effort-pending">
            {busy ? `Effort changes to ${choiceLabel(EFFORT_CHOICES, effort)} after this turn` : `Switching to ${choiceLabel(EFFORT_CHOICES, effort)} effort…`}
          </p>
        )}
        {(error ?? notice) && (
          <div className="col-span-2 flex flex-col gap-1 px-4 pb-2 text-body">
            {error && (
              <p role="alert" className="text-cf-error-text" data-testid="thread-composer-error">
                {error}
              </p>
            )}
            {notice && (
              <p role="status" className="text-cf-warning-text">
                {notice}
              </p>
            )}
          </div>
        )}
      </div>
      <CompletionCard completion={completion} above />
      <PromptHistoryCard picker={picker.card} above />
    </div>
  );
}
