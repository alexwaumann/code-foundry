import { draftKey, type ComposeTarget } from "@/lib/compose";
import { pickDraftWorkspace, retargetComposeTab, setDraftProject, switchDraftTarget } from "@/stores/compose";
import { useUiStore } from "@/stores/ui";

/** What a composer's place controls (the switcher, its link line) pick: one call per kind of row. */
export interface SwitchTarget {
  pickProject: (projectId: string) => void;
  pickWorkspace: (workspaceId: string) => void;
  pickNoProject: () => void;
}

/**
 * The picks the composer's place controls make, the same from the switcher's rows and from
 * the line under it: a workspace makes its members the set and the thread's reference; a
 * project makes that project the whole set (no workspace); No project moves the draft to the
 * no-project composer (stores/compose switchDraftTarget), and on the no-project composer any
 * pick moves it to that target.
 *
 * In the window shell's compose tab (`tabId`), a pick of another target moves the tab itself
 * (stores/compose retargetComposeTab): its params, and so its draft row and what a reload
 * shows, follow.
 *
 * Every pick hands focus to the prompt: this composer's at once (`focusPrompt`), or, after a
 * move, the new composer's (stores/ui focusComposer, which it answers on mount).
 */
export function useSwitchTarget(target: ComposeTarget, focusPrompt: () => void, tabId?: string): SwitchTarget {
  const home = target.kind === "home";
  const { draft: _draft, ...current } = target;
  const move = (to: ComposeTarget) => {
    void (tabId ? retargetComposeTab(tabId, target, to) : switchDraftTarget(target, to)).then((ok) => {
      if (ok) useUiStore.getState().focusComposer();
      else focusPrompt();
    });
  };
  const pick = (write: Promise<boolean>) => {
    void write.then(focusPrompt);
  };
  return {
    pickProject: (projectId) => {
      const to: ComposeTarget = { kind: "project", projectId };
      if (home || (tabId && draftKey(current) !== draftKey(to))) move(to);
      else pick(setDraftProject(target, projectId));
    },
    pickWorkspace: (workspaceId) => {
      const to: ComposeTarget = { kind: "workspace", workspaceId };
      if (home || (tabId && draftKey(current) !== draftKey(to))) move(to);
      else pick(pickDraftWorkspace(target, workspaceId));
    },
    pickNoProject: () => {
      if (home) focusPrompt();
      else move({ kind: "home" });
    },
  };
}
