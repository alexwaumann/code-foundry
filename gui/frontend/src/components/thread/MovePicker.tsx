import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { Check, ChevronDown, Layers } from "lucide-react";
import { CollisionTip } from "@/components/compose/CollisionBanner";
import { ComposerPicker } from "@/components/compose/ComposerPicker";
import { placementCheckouts, usePlacement, usePlacementPickers, usePrimaryPicker } from "@/components/compose/placement";
import { ProjectBadge } from "@/components/compose/ProjectRows";
import { useCollisions } from "@/components/compose/useCollisions";
import { useProjectRows } from "@/components/compose/useProjectRows";
import { NoGitBadge } from "@/components/icons/NoGitBadge";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  Dialog,
  DialogBody,
  DialogButton,
  DialogButtons,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogSubtitle,
  DialogTitle,
} from "@/components/ui/dialog";
import type { HintProject } from "@/lib/collisionHints";
import type { WorktreeChoice } from "@/lib/compose";
import { firstTarget, moveArgs, moveLine, moveTargetKey, type MoveTarget } from "@/lib/move";
import { resolveSet, type ResolvedSet } from "@/lib/projectSet";
import { cn } from "@/lib/utils";
import { closeMovePicker, focusDropped, focusMovedThreadPrompt, holdMovePicker, moveThread, useMovePickerStore } from "@/stores/movePicker";
import { useProjectsStore } from "@/stores/projects";
import { useThreadsStore } from "@/stores/threads";
import { useWorkspacesStore } from "@/stores/workspaces";

/** The filter's placeholder, and the line under where it works. */
export const MOVE_FILTER = "Find a project";
export const MOVE_FOOTER = "Claude keeps the conversation and carries on there.";

/** The check on the row that Move moves to. */
function Picked({ on }: { on: boolean }) {
  return <Check aria-hidden className={cn("size-3.5 shrink-0 text-cf-text-muted", !on && "invisible")} />;
}

/**
 * A workspace's row: layers, its name, and "N projects" on the right. A search matches its
 * name only: the row does not show its members, and a project's name typed in full must
 * land on the project, not on a workspace listed above it.
 */
function WorkspaceItem({ id, picked, onPick }: { id: string; picked: boolean; onPick: (t: MoveTarget) => void }) {
  const name = useWorkspacesStore((s) => s.byId[id]?.name ?? id);
  const n = useWorkspacesStore((s) => s.byId[id]?.members.length ?? 0);
  return (
    <CommandItem
      value={`ws:${id}`}
      keywords={[name]}
      onSelect={() => {
        onPick({ kind: "workspace", workspaceId: id });
      }}
      data-workspace={id}
      data-picked={picked || undefined}
      aria-checked={picked}
      className="gap-2.5"
    >
      <span aria-hidden className="flex size-5 shrink-0 items-center justify-center text-cf-text-muted">
        <Layers className="size-3.5" />
      </span>
      <span className="truncate">{name}</span>
      <span className="ml-auto shrink-0 pl-3 text-caption text-cf-text-muted">{n === 1 ? "1 project" : `${String(n)} projects`}</span>
      <Picked on={picked} />
    </CommandItem>
  );
}

/** A project's row: its badge, its name, and "No git" on the right for a plain folder. */
function ProjectItem({ id, picked, onPick }: { id: string; picked: boolean; onPick: (t: MoveTarget) => void }) {
  const name = useProjectsStore((s) => s.byId[id]?.name ?? id);
  const path = useProjectsStore((s) => s.byId[id]?.path ?? "");
  const noGit = useProjectsStore((s) => s.byId[id]?.git === false);
  return (
    <CommandItem
      value={id}
      keywords={[name, path]}
      onSelect={() => {
        onPick({ kind: "project", projectId: id });
      }}
      data-project={id}
      data-picked={picked || undefined}
      aria-checked={picked}
      className="gap-2.5"
    >
      <ProjectBadge name={name} className="size-5 rounded-sm" />
      <span className="truncate">{name}</span>
      <span className="ml-auto shrink-0 pl-3 text-caption text-cf-text-muted">{noGit ? "No git" : ""}</span>
      <Picked on={picked} />
    </CommandItem>
  );
}

/**
 * Where to: a filter, the workspaces, then the projects (cmd+N's order). ↑↓ and Enter pick a
 * row, which takes the check; ⌘Enter is Move's, not the list's.
 */
function TargetList({ target, onPick }: { target: MoveTarget | null; onPick: (t: MoveTarget) => void }) {
  const { workspaces, projects } = useProjectRows();
  // A call of thread.move with ask may give the project, which the filter starts with.
  const [search, setSearch] = useState(() => useMovePickerStore.getState().query);
  const key = target ? moveTargetKey(target) : "";
  return (
    <Command
      loop
      label="Move to"
      // The filter as a field of the dialog: boxed, not a palette's top row.
      className="overflow-visible bg-transparent [&_[data-slot=command-input-wrapper]]:h-9 [&_[data-slot=command-input-wrapper]]:rounded-md [&_[data-slot=command-input-wrapper]]:border [&_[data-slot=command-input-wrapper]]:border-cf-border [&_[data-slot=command-input-wrapper]]:px-2.5 [&_[data-slot=command-input-wrapper]]:focus-within:border-cf-focus"
      data-testid="move-targets"
      onKeyDown={(e) => {
        // ⌘Enter is Move's, as everywhere in the frame, not the list's pick: cmdk takes any Enter, and
        // the frame passes over a key that a list stopped, so Move is pressed here.
        if (e.key !== "Enter" || !e.metaKey || e.nativeEvent.isComposing) return;
        e.preventDefault();
        const move = e.currentTarget.closest("[data-slot=dialog-content]")?.querySelector<HTMLButtonElement>("[data-dialog-main]");
        if (move && !move.disabled && !e.repeat) move.click();
      }}
    >
      <CommandInput placeholder={MOVE_FILTER} value={search} onValueChange={setSearch} className="h-8 py-1.5 text-body-sm" data-testid="move-filter" />
      <CommandList className="mt-2 max-h-56 rounded-md border border-cf-border p-1">
        <CommandEmpty>No project or workspace matches.</CommandEmpty>
        {workspaces.length > 0 && (
          <CommandGroup heading="Workspaces">
            {workspaces.map((id) => (
              <WorkspaceItem key={id} id={id} picked={key === `ws:${id}`} onPick={onPick} />
            ))}
          </CommandGroup>
        )}
        {projects.length > 0 && (
          <CommandGroup heading={workspaces.length > 0 ? "Projects" : undefined}>
            {projects.map((id) => (
              <ProjectItem key={id} id={id} picked={key === id} onPick={onPick} />
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
}

/** The set a target stands for (lib/projectSet resolveSet), the primary the user picked over the workspace's default. */
function useTargetSet(target: MoveTarget, primaryChoice: string | null): { set: ResolvedSet; name: string } {
  const wsId = target.kind === "workspace" ? target.workspaceId : "";
  const wsKey = useWorkspacesStore(
    useShallow((s) => {
      const w = s.byId[wsId];
      return w ? [w.name, w.defaultPrimary ?? "", ...w.members.map((m) => m.projectId)] : [];
    }),
  );
  const known = useProjectsStore(useShallow((s) => s.order));
  const projectId = target.kind === "project" ? target.projectId : "";
  const projectName = useProjectsStore((s) => s.byId[projectId]?.name ?? projectId);
  const [wsName = ""] = wsKey;
  const set = useMemo(() => {
    const [, dp = "", ...ms] = wsKey;
    const defaults = target.kind === "project" ? { projects: [target.projectId], workspace: "" } : { projects: ms, workspace: wsId };
    return resolveSet({ projects: null, workspace: null, primary: primaryChoice }, defaults, {
      known: (id) => known.includes(id),
      workspace: (id) => (id === wsId && wsKey.length > 0 ? { members: ms, defaultPrimary: dp } : undefined),
    });
  }, [target, primaryChoice, known, wsId, wsKey]);
  return { set, name: target.kind === "project" ? projectName : wsName || wsId };
}

/**
 * Where it works in the picked project or workspace: the composer's own Work in, Branch from and
 * Run in pickers (components/compose/placement.ts) over the target's set, with the settings'
 * defaults, a line saying what the choice does, and the buttons, Move with what they show.
 * Mounted again for each target, so a choice made for one does not carry to the next.
 */
function Placement({ threadId, target }: { threadId: string; target: MoveTarget }) {
  const [choice, setChoice] = useState<WorktreeChoice | null>(null);
  const [base, setBase] = useState<string | null>(null);
  const [primaryChoice, setPrimaryChoice] = useState<string | null>(null);
  const [workInOpen, setWorkInOpen] = useState(false);
  const { set, name } = useTargetSet(target, primaryChoice);
  const placement = usePlacement(set, choice);
  const pickers = usePlacementPickers(placement, { base: base ?? "", workInOpen });
  const primary = usePrimaryPicker(set, target.kind === "workspace" ? name : "", set.primary);
  const mainPath = placement.noGitPath ?? placement.worktrees.find((w) => w.isMain)?.path;
  const mine = useMemo(() => (projects: Readonly<Record<string, HintProject>>) => placementCheckouts(placement, set.projectIds, set.primary, projects), [placement, set.projectIds, set.primary]);
  const found = useCollisions(mine);
  const collisionTip = useMemo(() => (found.length > 0 ? <CollisionTip list={found} /> : null), [found]);
  const move = () => {
    const args = moveArgs(threadId, target, { worktree: placement.worktree, base: pickers.base.show ? (base ?? "") : "", primary: set.primary, mainPath });
    void moveThread(threadId, args, name);
  };
  const noGit = placement.noGitPath !== undefined;
  return (
    <>
      <div className="mt-4 grid min-w-0 gap-1.5" data-testid="move-placement" data-target={target.kind === "project" ? target.projectId : target.workspaceId}>
        <p className="text-label">Works in</p>
        <div className="-ml-1 flex min-w-0 flex-wrap items-center gap-0.5" data-testid="move-pills">
          {noGit ? (
            <NoGitBadge className="mx-1 h-6 rounded-md px-1.5 text-caption" />
          ) : (
            <ComposerPicker
              label="Work in"
              icon={pickers.workIn.icon}
              text={pickers.workIn.text}
              value={pickers.workIn.value}
              groups={pickers.workIn.groups}
              onChange={(v) => {
                setChoice(pickers.workIn.choiceOf(v));
              }}
              filterPlaceholder={pickers.workIn.hasBranchSearch ? "Find existing branch" : undefined}
              onOpen={pickers.workIn.hasBranchSearch ? pickers.loadLists : undefined}
              onOpenChange={setWorkInOpen}
              contentClassName="w-90"
              listClassName="max-h-96"
              warning={collisionTip}
              data-testid="move-worktree"
            />
          )}
          {pickers.base.show && (
            <ComposerPicker
              label="Branch from"
              icon={pickers.base.icon}
              text={pickers.base.text}
              value={pickers.base.value}
              groups={pickers.base.groups}
              onChange={(v) => {
                setBase(pickers.base.baseOf(v));
              }}
              filterPlaceholder="Filter branches…"
              onOpen={pickers.loadLists}
              footer={pickers.base.footer}
              contentClassName="w-72"
              data-testid="move-base"
            />
          )}
          {target.kind === "workspace" && primary.show && (
            <ComposerPicker
              label="Run in"
              icon={primary.icon}
              text={primary.text}
              value={primary.value}
              groups={primary.groups}
              onChange={setPrimaryChoice}
              className="ml-auto"
              contentClassName="w-64"
              data-testid="move-primary"
            />
          )}
        </div>
        <p className="text-caption text-pretty" data-testid="move-line">
          {moveLine({ worktree: placement.worktree, set: placement.isSet, many: placement.many, noGit, mainPath })} {MOVE_FOOTER}
        </p>
      </div>
      <DialogButtons>
        <DialogButton onClick={() => { closeMovePicker(threadId); }} data-testid="move-cancel">Cancel</DialogButton>
        <DialogButton main onClick={move} data-testid="move-submit">Move</DialogButton>
      </DialogButtons>
    </>
  );
}

/**
 * The header crumb's place for a No project thread as the move dialog's trigger: a chevron
 * after "No project". The dialog lists the workspaces and projects with the check on the one
 * it moves to, shows where it works there, and Move invokes thread.move (stores/movePicker.ts).
 * Escape and Cancel close it.
 */
export function MovePicker({ threadId, children }: { threadId: string; children: ReactNode }) {
  const open = useMovePickerStore((s) => s.open === threadId);
  // Leaving the thread (its header unmounts) closes it, so coming back does not reopen it.
  // A header that mounts again at once (its tab drawn as it opens, React's effect replay)
  // is not leaving: the dialog a menu asked for while the thread's tab opened stays open.
  // The thread moving (from here or the CLI) unmounts the trigger with the dialog: when
  // the keyboard was in either, it falls to the body, so the thread's prompt takes it. Only
  // then: a header remounting while the keyboard is nowhere of its own (the menu that asked
  // for the dialog just went) must not leave a request the prompt serves once the dialog
  // has the keyboard, which would close it.
  const hadKeyboard = useRef(false);
  const onFocus = () => {
    hadKeyboard.current = true;
  };
  const onBlur = () => {
    hadKeyboard.current = false;
  };
  useEffect(() => {
    const done = holdMovePicker(threadId);
    return () => {
      done();
      if (hadKeyboard.current && focusDropped()) focusMovedThreadPrompt(threadId);
    };
  }, [threadId]);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1 outline-none [--wails-draggable:no-drag] hover:bg-cf-control-hover hover:text-cf-text focus-visible:ring-1 focus-visible:ring-cf-focus aria-expanded:bg-cf-control-hover aria-expanded:text-cf-text"
        data-testid="thread-crumb-move"
        onClick={() => {
          useMovePickerStore.setState({ open: threadId });
        }}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        {children}
        <ChevronDown className="size-3.5 shrink-0 opacity-70" aria-hidden />
      </button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (!o) closeMovePicker(threadId);
        }}
      >
        <MoveDialog threadId={threadId} onFocus={onFocus} onBlur={onBlur} />
      </Dialog>
    </>
  );
}

/** The dialog's content, mounted with each opening (it unmounts on close): the check starts on firstTarget. */
function MoveDialog({ threadId, onFocus, onBlur }: { threadId: string; onFocus: () => void; onBlur: () => void }) {
  const name = useThreadsStore((s) => s.byId[threadId]?.name ?? "");
  const [picked, setPicked] = useState<MoveTarget | null>(null);
  const { workspaces, projects } = useProjectRows();
  const workspaceNames = useWorkspacesStore(useShallow((s) => workspaces.map((id) => s.byId[id]?.name ?? id)));
  const projectNames = useProjectsStore(useShallow((s) => projects.map((id) => s.byId[id]?.name ?? id)));
  const [query] = useState(() => useMovePickerStore.getState().query);
  const rows = (ids: readonly string[], names: readonly string[]) => ids.map((id, i) => ({ id, name: names[i] ?? id }));
  const target = picked ?? firstTarget(query, rows(workspaces, workspaceNames), rows(projects, projectNames));
  return (
    <DialogContent width={448} className="max-h-[85vh] overflow-y-auto" data-testid="move-picker" onFocus={onFocus} onBlur={onBlur}>
      <DialogHeader>
        <DialogTitle>Move to another project</DialogTitle>
        <DialogSubtitle>
          <DialogDescription className="truncate" data-testid="move-thread">{name || "This thread"}</DialogDescription>
        </DialogSubtitle>
      </DialogHeader>
      <DialogBody>
        <TargetList target={target} onPick={setPicked} />
      </DialogBody>
      {target ? (
        <Placement key={moveTargetKey(target)} threadId={threadId} target={target} />
      ) : (
        <DialogButtons>
          <DialogButton onClick={() => { closeMovePicker(threadId); }} data-testid="move-cancel">Cancel</DialogButton>
          <DialogButton main disabled data-testid="move-submit">Move</DialogButton>
        </DialogButtons>
      )}
    </DialogContent>
  );
}
