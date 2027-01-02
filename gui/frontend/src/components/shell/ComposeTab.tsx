import { useCallback, useEffect, useRef } from "react";
import { attachmentsParam } from "@/api/composer";
import { Composer } from "@/components/compose/Composer";
import { DRAFT_KEY, draftKey, type ComposeTarget } from "@/lib/compose";
import { composerTextChanged, dropPickParams, fillComposer, usePendingDraft } from "@/shell/composerDrafts";
import { updateDraft, useComposeStore, worktreePick } from "@/stores/compose";
import { useLayoutStore, type TabEntry } from "@/stores/layout";
import { onPromptInserted } from "@/stores/promptHistory";
import { composeSelectionOf, focusedTab } from "@/stores/selectionBridge";
import { useThreadsStore } from "@/stores/threads";
import { selectAnyViewOpen, useViewsStore } from "@/stores/views";
import { useWorkspacesStore } from "@/stores/workspaces";

/**
 * The new-thread composer of a compose tab, for what its params say it starts from (project,
 * workspace, like; none: home), filled in with its `text`, `attachments` and `worktree` params when composer.open gave them. A draft tab's text is its own (its `draft` param, or the one being
 * started for it); what the user types or attaches starts, relabels and clears the draft
 * (shell/composerDrafts.ts).
 */
export function ComposeTab({ tab }: { tab: TabEntry }) {
  const likeProject = useThreadsStore((s) => (tab.params.like ? (s.byId[tab.params.like]?.projectId ?? "") : ""));
  const firstMember = useWorkspacesStore((s) => (tab.params.workspace ? (s.byId[tab.params.workspace]?.members[0]?.projectId ?? "") : ""));
  const pending = usePendingDraft(tab.id);
  const draft = tab.params.draft || pending;
  const sel = composeSelectionOf(tab.params, { likeProject, firstMember });
  const target: ComposeTarget = sel.likeThreadId
    ? { kind: "like", threadId: sel.likeThreadId }
    : sel.workspaceId
      ? { kind: "workspace", workspaceId: sel.workspaceId }
      : sel.noProject
        ? { kind: "home" }
        : { kind: "project", projectId: sel.projectId };
  const targetKey = draftKey(target);
  const onTextChange = useCallback(() => {
    composerTextChanged(tab.id, draft, targetKey);
  }, [tab.id, draft, targetKey]);
  // Text that composer.open gave the empty composer (its `text` param) makes it a draft of that
  // text, as if typed here. Before the target's own text, which then stays the target's. Not
  // while a sheet (Settings, Themes, Usage) is over the window, which keeps the keyboard: the text comes in as
  // the sheet closes, and the prompt takes the keyboard with it (Composer), so that what the
  // user types once it shows lands there. Ask the model runs composer.open from the sheet.
  const covered = useViewsStore(selectAnyViewOpen);
  const fill = draft || covered ? "" : (tab.params.text ?? "");
  // The files it staged for the composer (its `attachments` param) come in with the text.
  const files = draft || covered ? "" : (tab.params.attachments ?? "");
  // The checkout it named (its `worktree` param) is the pick, as the checkout's New thread here
  // picks it: with the text, the new draft's; without, the composer's, and the params then go. A
  // pick the user made in the composer stays unless they chose this one (`worktreeChosen`).
  const worktree = draft || covered ? "" : (tab.params.worktree ?? "");
  const chosen = tab.params.worktreeChosen === "true";
  // Where the workspace's thread starts (its `primary` param: a member or "workspace") is the pick too.
  const primary = draft || covered ? "" : (tab.params.primary ?? "");
  useEffect(() => {
    const pick = { ...(worktree ? worktreePick(targetKey, worktree, chosen) : {}), ...(primary ? { primary } : {}) };
    if (fill || files) void fillComposer(tab.id, fill, attachmentsParam(files), pick);
    else if (worktree || primary) {
      updateDraft(targetKey, pick);
      void dropPickParams(tab.id);
    }
  }, [tab.id, fill, files, worktree, chosen, primary, targetKey]);
  // Text already there when the tab shows its empty composer (a heading pick in a space with no
  // pane moved it here) is a draft, as if typed here. Not No project's: its welcome prefill is not
  // the user's text.
  const home = target.kind === "home";
  useEffect(() => {
    if (!draft && !home) composerTextChanged(tab.id, "", targetKey);
  }, [tab.id, draft, home, targetKey]);
  // An attachment added or removed (pasted, dropped, picked, its × or a file gone) changes the
  // draft as text does: the first one starts it, and the last one of a draft without text going clears it.
  const storeKey = draft ? DRAFT_KEY + draft : targetKey;
  const attachments = useComposeStore((s) => s.drafts[storeKey]?.attachments.length ?? 0);
  const seen = useRef(attachments);
  useEffect(() => {
    if (seen.current === attachments) return;
    seen.current = attachments;
    composerTextChanged(tab.id, draft, targetKey);
  }, [attachments, tab.id, draft, targetKey]);
  // A draft's text changed from outside the editor (a heading pick that drops tags another
  // project's checkout cannot have, a chip removed), which the editor does not report as typing:
  // relabelled or, emptied, cleared as typed text is. Only a draft's own key: an empty composer's
  // target key is also written without the user (No project's welcome prefill, a space's No
  // project text, a second empty composer on the target). A retarget writes the text before the
  // tab's params change, so `targetKey` may still be the old one here; it is only the fallback.
  const draftText = useComposeStore((s) => (draft ? (s.drafts[DRAFT_KEY + draft]?.text ?? "") : ""));
  const seenText = useRef({ draft, text: draftText });
  useEffect(() => {
    const prev = seenText.current;
    seenText.current = { draft, text: draftText };
    if (!draft || prev.draft !== draft || prev.text === draftText) return;
    composerTextChanged(tab.id, draft, targetKey);
  }, [draftText, tab.id, draft, targetKey]);
  // A prompt picked from history (Up in the prompt, the palette's Prompts page) is put in the
  // draft without the editor reporting it: it starts the draft as typed text does. An empty
  // composer's key can be another empty tab's too, so only the window's focused tab takes it.
  useEffect(
    () =>
      onPromptInserted((key) => {
        if (key !== storeKey) return;
        if (!draft && focusedTab(useLayoutStore.getState())?.id !== tab.id) return;
        composerTextChanged(tab.id, draft, targetKey);
      }),
    [storeKey, tab.id, draft, targetKey],
  );
  return (
    // One composer per tab: a heading pick that moves the tab to another target keeps its editor
    // (the draft's text, the caret, an IME composition), as a draft's id arriving does.
    <Composer
      key={tab.id}
      projectId={sel.projectId}
      workspaceId={sel.workspaceId}
      noProject={sel.noProject}
      likeThreadId={sel.likeThreadId}
      draftId={draft || undefined}
      onTextChange={onTextChange}
      tabId={tab.id}
    />
  );
}
