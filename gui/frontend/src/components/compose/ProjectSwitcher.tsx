import { useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { ProjectRow, ProjectRowGroups, WorkspaceRow } from "./ProjectRows";
import { rankPickerRows, usePickerRows } from "./useProjectRows";
import { useSwitchTarget } from "./useSwitchTarget";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { draftKey, type ComposeTarget } from "@/lib/compose";
import { cn } from "@/lib/utils";

/**
 * The new-thread composer's place, under its heading: a bordered box with the place's badge,
 * its name (the workspace's, the project's, "N projects", "No project", "Pick a project")
 * and a chevron, that opens the project picker: a single pick over the same rows as cmd+N's
 * picker, grouped (ProjectRowGroups: workspaces, then projects). A workspace row makes its
 * members the set and the thread's reference; a project row makes that project the whole set
 * (no workspace); on the no-project composer any row moves the draft to that target
 * (useSwitchTarget). There is no "No project" row: the line under the box has it
 * (PlaceLine). The row of the current target is checked: the referenced workspace, or a
 * lone project. Adding to the set is the chip row's "Add project".
 *
 * A query replaces the groups with one list of the rows that match, best first, as cmd+N's
 * picker shows them (rankPickerRows; cmdk's own filtering is off): the top row is the
 * highlighted one, so Enter picks the best match, not the first group's first match.
 *
 * Every pick closes the list; it, Esc and a click away all hand focus to the prompt. The
 * composer's first Tab stop.
 */
export function ProjectSwitcher({
  target,
  name,
  mark,
  placeholder = false,
  set,
  disabled,
  focusPrompt,
  tabId,
}: {
  target: ComposeTarget;
  name: string;
  /** The place's badge before the name; none for an emptied set. */
  mark?: ReactNode;
  /** The name is a prompt to pick ("Pick a project"), not a place: muted. */
  placeholder?: boolean;
  /** The draft's set: the row it names is checked. */
  set: { projectIds: readonly string[]; workspaceId: string };
  disabled: boolean;
  /**
   * Focuses the prompt now (not a frame later: a deferred focus can land after the next
   * popover opened and close it as a focus outside). A move to another composer uses
   * stores/ui focusComposer, which the new composer answers on mount.
   */
  focusPrompt: () => void;
  /** The compose tab it is drawn in (the window shell); none in the classic window. */
  tabId?: string;
}) {
  const [open, setOpen] = useState(false);
  // Controlled so every opening starts unfiltered.
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const { rows, workspaces, projects, loaded } = usePickerRows();
  const filtering = query.trim() !== "";
  // No "No project" row here: the line under the box has it.
  const ranked = useMemo(() => (filtering ? rankPickerRows(rows, query).flatMap((r) => (r.kind === "none" ? [] : [r])) : []), [filtering, rows, query]);
  const home = target.kind === "home";
  const picks = useSwitchTarget(target, focusPrompt, tabId);

  const checked = (value: string) => {
    if (home) return false;
    if (set.workspaceId) return value === draftKey({ kind: "workspace", workspaceId: set.workspaceId });
    return set.projectIds.length === 1 && value === set.projectIds[0];
  };
  const pickProject = (projectId: string) => {
    setOpen(false);
    picks.pickProject(projectId);
  };
  const pickWorkspace = (workspaceId: string) => {
    setOpen(false);
    picks.pickWorkspace(workspaceId);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) setQuery("");
        setOpen(o);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`Change projects: ${name}`}
          aria-haspopup="dialog"
          data-compose-stop
          data-testid="composer-project-trigger"
          className={cn(
            "inline-flex h-8 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-cf-border-strong bg-cf-surface-raised pr-2 pl-1.5 text-label outline-none hover:bg-cf-control-hover focus-visible:ring-[3px] focus-visible:ring-cf-focus/50 disabled:cursor-default disabled:opacity-50 data-[state=open]:bg-cf-control-hover",
            !mark && "pl-2.5",
          )}
        >
          {mark}
          <span className={cn("min-w-0 truncate", placeholder && "text-cf-text-muted")} data-testid="composer-project-name">
            {name}
          </span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-cf-text-muted" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        align="center"
        sideOffset={8}
        className="w-80 p-0 text-left text-body tracking-normal"
        data-testid="composer-project-list"
        onOpenAutoFocus={(e) => {
          // cmdk handles keys on its input: focus that, not the popover.
          e.preventDefault();
          inputRef.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          // The prompt, never the heading: after a pick, Esc or a click away alike. This
          // runs after the exit animation: not when another control (Add project's list)
          // has the keyboard by then, or it would close as a focus outside.
          e.preventDefault();
          const el = document.activeElement;
          if (!el || el === document.body || contentRef.current?.contains(el)) focusPrompt();
        }}
      >
        <Command loop shouldFilter={false} label="Projects of the thread" className="rounded-lg outline-hidden">
          <CommandInput ref={inputRef} placeholder="Switch to a workspace or project…" aria-label="Filter projects" value={query} onValueChange={setQuery} />
          <CommandList className="max-h-80">
            <CommandEmpty>{loaded ? "No matching projects." : "Loading projects…"}</CommandEmpty>
            {filtering ? (
              ranked.length > 0 && (
                <CommandGroup data-testid="composer-project-matches">
                  {ranked.map((row) =>
                    row.kind === "project" ? (
                      <ProjectRow key={row.value} id={row.id} current={checked(row.value)} onPick={pickProject} />
                    ) : (
                      <WorkspaceRow key={row.value} id={row.id} current={checked(row.value)} onPick={pickWorkspace} />
                    ),
                  )}
                </CommandGroup>
              )
            ) : (
              <ProjectRowGroups workspaces={workspaces} projects={projects} checked={checked} onPickProject={pickProject} onPickWorkspace={pickWorkspace} />
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
