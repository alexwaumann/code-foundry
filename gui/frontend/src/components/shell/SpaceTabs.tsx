import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Pencil, Trash2 } from "lucide-react";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { afterRev } from "@/shell/commands";
import { onStripKeyDown } from "@/shell/stripKeys";
import { clearSpaceDropCue, useSpaceDropCue } from "@/shell/drag/spaceDropCue";
import { useSpaceDropTarget } from "@/shell/drag/state";
import { moveSpace, renameSpace, switchSpace } from "@/shell/spaceActions";
import { reorderIndex } from "@/shell/spaces";
import { keepInView } from "@/shell/stripScroll";
import { useLayoutStore } from "@/stores/layout";
import { openRemoveSpaceDialog } from "@/stores/removeSpaceDialog";
import { useNeedsBySpace, useNeedsScope, useUnreadBySpace } from "@/stores/shellList";
import { SpaceIcon } from "./SpaceIcon";
import "./spaceDrop.css";

/** The name field over a tab being renamed: Enter or leaving it renames, Escape keeps the name. */
function NameField({ spaceId, name, onDone }: { spaceId: string; name: string; onDone: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) void renameSpace(spaceId, ref.current?.value ?? "");
    onDone();
  };
  return (
    <input
      ref={ref}
      defaultValue={name}
      aria-label="Space name"
      className="w-28 min-w-0 rounded-sm bg-cf-surface px-1 text-body-sm text-cf-text outline-none ring-1 ring-cf-focus"
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      }}
      onBlur={() => {
        finish(true);
      }}
      data-testid="space-name-field"
    />
  );
}

interface SpaceTabProps {
  spaceId: string;
  current: boolean;
  count: number;
  /** Whether the space has unread threads (lib/shellSections.ts isUnread); false for the current tab. */
  unread: boolean;
  only: boolean;
  renaming: boolean;
  onRename: (on: boolean) => void;
}

/**
 * One space in the top bar: its layout glyph, its name and its count of threads that need the user
 * (0 draws none; SpaceTabs decides which tabs get one). A space with unread threads (`unread`) has a
 * brighter, heavier name and, where no count is drawn, a small dot in the theme's success colour
 * (the sidebar's Finished); a count takes the dot's place. The current one is filled with the theme's
 * accent, so it is the loudest thing in the bar. A click shows it; a double click or its menu
 * renames it; its menu removes it (not the last one); it drags to reorder. While a tab or a pane of the grid is dragged over it, it is marked: a
 * drop moves them to this space (ShellDnd).
 */
function SpaceTab({ spaceId, current, count, unread, only, renaming, onRename }: SpaceTabProps) {
  const name = useLayoutStore((s) => s.spaces[spaceId]?.name ?? "");
  const cue = useSpaceDropCue(spaceId);
  const dropping = useSpaceDropTarget(spaceId) || cue === "pending";
  // dnd-kit's attributes are left out: the tab is a tab (role, tabIndex), and their aria-disabled
  // while renaming would mark the name field inside it disabled too.
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: spaceId, disabled: renaming });
  // Rename… picked in the menu starts as the menu closes: started earlier, the menu's focus trap and
  // then its focus return to the tab take the field's focus, and the blur ends the rename at once.
  const renameOnClose = useRef(false);
  // While its name is edited the current tab drops its accent fill: the field and its focus ring read on the bar, not on the accent.
  const filled = current && !renaming;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={setNodeRef}
          {...listeners}
          role="tab"
          aria-selected={current}
          tabIndex={current ? 0 : -1}
          style={{ transform: CSS.Translate.toString(transform), transition }}
          className={cn(
            "flex h-7 max-w-48 min-w-0 shrink-0 cursor-default items-center gap-1.5 rounded-md border px-2 text-body-sm outline-none select-none [--wails-draggable:no-drag] focus-visible:ring-1 focus-visible:ring-cf-focus",
            filled ? "border-transparent bg-cf-accent font-medium text-cf-accent-foreground" : "border-transparent text-cf-text-muted hover:bg-cf-control-hover/40 hover:text-cf-text",
            unread && !filled && "font-medium text-cf-text",
            renaming && "text-cf-text hover:bg-transparent",
            dropping && "border-cf-focus bg-cf-focus/15 text-cf-text",
            isDragging && "z-10 opacity-70",
          )}
          onClick={() => {
            if (!renaming) void switchSpace(spaceId);
          }}
          onDoubleClick={() => {
            onRename(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              void switchSpace(spaceId);
            }
            if (e.key === "F2") onRename(true);
          }}
          data-testid="space-tab"
          data-space-id={spaceId}
          data-current={current || undefined}
          data-unread={unread || undefined}
          data-drop-target={dropping || undefined}
          data-drop-cue={cue ?? undefined}
        >
          <SpaceIcon spaceId={spaceId} filled={filled} className={cue === "received" ? "cf-space-received" : undefined} />
          {renaming ? (
            <NameField
              spaceId={spaceId}
              name={name}
              onDone={() => {
                onRename(false);
              }}
            />
          ) : (
            <Tip label={name} whenTruncated side="bottom">
              <span className="min-w-0 truncate" data-testid="space-tab-name">
                {name}
              </span>
            </Tip>
          )}
          {count > 0 && (
            <span
              className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-cf-warning-surface px-1 text-caption-sm font-medium text-cf-warning-text tabular-nums"
              aria-label={`${String(count)} ${count === 1 ? "thread needs" : "threads need"} you`}
              data-testid="space-tab-count"
            >
              {count}
            </span>
          )}
          {count === 0 && unread && (
            <span className="size-1.5 shrink-0 rounded-full bg-cf-success-text" role="img" aria-label="Finished threads you have not seen" data-testid="space-tab-unread" />
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        data-testid="space-tab-menu"
        onCloseAutoFocus={(e) => {
          if (!renameOnClose.current) return;
          renameOnClose.current = false;
          e.preventDefault();
          onRename(true);
        }}
      >
        <ContextMenuItem
          onSelect={() => {
            renameOnClose.current = true;
          }}
          data-testid="space-tab-rename"
        >
          <Pencil />
          Rename…
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          disabled={only}
          onSelect={() => {
            openRemoveSpaceDialog(spaceId);
          }}
          data-testid="space-tab-remove"
        >
          <Trash2 />
          {only ? "The last space stays" : "Remove space…"}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Scrolls the strip so the space's tab shows. */
function showTab(strip: HTMLElement | null, spaceId: string): void {
  const el = strip?.querySelector<HTMLElement>(`[data-testid="space-tab"][data-space-id="${window.CSS.escape(spaceId)}"]`);
  if (strip && el) keepInView(strip, el, false);
}

/**
 * The space tabs of the top bar, in their order: a quiet row, the current one a solid accent pill. A switch is
 * instant: nothing here animates.
 * A tab's count says what the sidebar's Needs you does not list (docs/notes/space-tab-counts-scope.md):
 * with Needs you in every space (sidebar.needs_scope "all") no tab has one; with it in this space
 * only, every tab but the current one shows its own. In either scope every tab but the current one
 * whose space has unread threads (an unseen finished turn, a call that does not block) has a
 * brighter name and a dot, the count taking the dot's place, so a turn that finished in another
 * space is findable. The sidebar collapsed to its rail changes nothing.
 * Dragging one to another place moves it there (space.move); the new order shows until the
 * daemon's commit arrives, so the tab does not jump back. More tabs than room scroll sideways (no
 * scrollbar drawn; a plain mouse wheel scrolls them too), and the current one, or the one being
 * renamed, is kept in view.
 */
export function SpaceTabs({ renaming, onRenaming }: { renaming: string; onRenaming: (id: string) => void }) {
  const stored = useLayoutStore((s) => s.spaceOrder);
  const current = useLayoutStore((s) => s.currentSpaceId);
  const counts = useNeedsBySpace();
  const unread = useUnreadBySpace();
  const scope = useNeedsScope();
  const [moved, setMoved] = useState<readonly string[] | null>(null);
  const order = moved ?? stored;
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const stripRef = useRef<HTMLDivElement>(null);
  const shown = renaming || current;
  const shownRef = useRef(shown);
  const orderKey = order.join(",");
  // The current tab (or the one being renamed) in view when it changes or a space comes or goes.
  useLayoutEffect(() => {
    shownRef.current = shown;
    showTab(stripRef.current, shown);
  }, [shown, orderKey]);
  // And when the window makes the strip narrower or wider (only then: a scroll by hand stays).
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    let width = strip.clientWidth;
    const ro = new ResizeObserver(() => {
      if (strip.clientWidth === width) return;
      width = strip.clientWidth;
      showTab(strip, shownRef.current);
    });
    ro.observe(strip);
    return () => {
      ro.disconnect();
    };
  }, []);
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const id = String(active.id);
    const index = over ? reorderIndex(order, id, String(over.id)) : null;
    if (index === null) return;
    const next = order.filter((x) => x !== id);
    next.splice(index - 1, 0, id);
    setMoved(next);
    void moveSpace(id, index)
      .then((res) => (res ? afterRev(res.revision) : undefined))
      .finally(() => {
        setMoved(null);
      });
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} autoScroll={false} onDragStart={clearSpaceDropCue} onDragEnd={onDragEnd}>
      <SortableContext items={[...order]} strategy={horizontalListSortingStrategy}>
        {/* Not flex-1: the bar between "+" and the bell stays the window's drag band. The 1px padding keeps a tab's focus ring from being cut. */}
        <div
          ref={stripRef}
          onKeyDown={onStripKeyDown}
          role="tablist"
          aria-label="Spaces"
          className="-mr-px ml-1.75 flex min-w-0 items-center gap-1 self-stretch overflow-x-auto px-px [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          data-testid="space-tabs"
          onWheel={(e) => {
            // A plain mouse wheel scrolls only up and down: sideways here. A trackpad sends deltaX itself.
            const el = e.currentTarget;
            if (e.deltaX !== 0 || e.deltaY === 0 || el.scrollWidth <= el.clientWidth) return;
            el.scrollLeft += e.deltaY;
          }}
        >
          {order.map((id) => (
            <SpaceTab
              key={id}
              spaceId={id}
              current={id === current}
              count={scope === "space" && id !== current ? (counts[id] ?? 0) : 0}
              unread={id !== current && (unread[id] ?? 0) > 0}
              only={order.length < 2}
              renaming={renaming === id}
              onRename={(on) => {
                onRenaming(on ? id : "");
              }}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}
