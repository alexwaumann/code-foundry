import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger,
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
  Tip, cn,
} from "@cf/ui";
import { ChevronRight, Ellipsis, Folder, SquareArrowOutUpRight } from "@cf/icons";
import { FINDER } from "./actions.js";
import { useApps, type App } from "./data.js";

/**
 * The pages' menus: a row's right-click menu and a ⋯ dropdown, from one list of entries. Text only,
 * as the app's Projects menus are. A picked item runs once the menu has closed and the keyboard is
 * back on the page's list, so that a dialog it opens keeps the focus.
 */
export type Entry =
  | "separator"
  | { label: string; onSelect: () => void; destructive?: boolean; badge?: number; disabled?: boolean }
  | { kind: "open-in"; target: OpenInTarget }
  | { kind: "sub"; label: string; children: ReactNode };

/** What an Open in list opens: the folder in Finder, in an editor, and a terminal there (null: no place for one). */
export interface OpenInTarget {
  reveal: () => void;
  openWith: (bundleId: string) => void;
  terminal: (() => void) | null;
}

type Kind = "context" | "dropdown";

const PARTS = {
  context: { Item: ContextMenuItem, Separator: ContextMenuSeparator, Sub: ContextMenuSub, SubTrigger: ContextMenuSubTrigger, SubContent: ContextMenuSubContent },
  dropdown: { Item: DropdownMenuItem, Separator: DropdownMenuSeparator, Sub: DropdownMenuSub, SubTrigger: DropdownMenuSubTrigger, SubContent: DropdownMenuSubContent },
} as const;

interface Pick {
  kind: Kind;
  /** Runs `run` once the menu has closed. */
  pick: (run: () => void) => void;
  /** Closes the menu from `from` (a sub trigger Radix does not close), then runs `run`. */
  close: (run: () => void, from: HTMLElement) => void;
}

const PickContext = createContext<Pick>({ kind: "context", pick: (run) => run(), close: (run) => run() });

/** The menu's item, of the kind of menu it is in: for a part drawn in a sub menu. */
export function MenuItem({ children, onSelect, className }: { children: ReactNode; onSelect: () => void; className?: string }) {
  const { kind, pick } = useContext(PickContext);
  const { Item } = PARTS[kind];
  return <Item className={className} onSelect={() => pick(onSelect)}>{children}</Item>;
}

/** The menu's parts (a context menu's or a dropdown's) and its pick: for a part drawn in a sub menu. */
export function useMenuParts() {
  const { kind, pick } = useContext(PickContext);
  return { ...PARTS[kind], pick };
}

function Entries({ entries }: { entries: readonly Entry[] }) {
  const { kind, pick } = useContext(PickContext);
  const { Item, Separator, Sub, SubTrigger, SubContent } = PARTS[kind];
  return entries.map((e, i) => {
    if (e === "separator") return <Separator key={i} />;
    if (!("kind" in e)) {
      return (
        <Item key={i} variant={e.destructive ? "destructive" : "default"} disabled={e.disabled} onSelect={() => pick(e.onSelect)}>
          {e.label}
          {e.badge !== undefined && <span className="ml-auto pl-4 text-caption tabular-nums">{e.badge}</span>}
        </Item>
      );
    }
    if (e.kind === "open-in") return <OpenInSplitItem key={i} target={e.target} />;
    return (
      <Sub key={i}>
        <SubTrigger>{e.label}</SubTrigger>
        <SubContent className="menu-sub">{e.children}</SubContent>
      </Sub>
    );
  });
}

function usePick(kind: Kind): [Pick, () => void] {
  const picked = useRef<(() => void) | null>(null);
  const [value] = useState<Pick>(() => ({
    kind,
    pick: (run) => { picked.current = run; },
    close: (run, from) => {
      picked.current = run;
      from.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    },
  }));
  const flush = () => {
    const run = picked.current;
    picked.current = null;
    run?.();
  };
  return [value, flush];
}

/** Gives the keyboard back to the page's list when nothing else took it. */
function backToList(from: HTMLElement | null, also?: Element | null) {
  const active = document.activeElement;
  if (!active || active === document.body || active === also) from?.closest<HTMLElement>("[data-focus-root]")?.focus({ preventScroll: true });
}

/** A row's right-click menu; opening it puts the cursor on the row. `entries` is read as it opens. */
export function RowMenu({ entries, onOpen, children, className }: { entries: () => readonly Entry[]; onOpen: () => void; children: ReactNode; className?: string }) {
  const trigger = useRef<HTMLDivElement>(null);
  const [pick, flush] = usePick("context");
  const [open, setOpen] = useState(false);
  return (
    <ContextMenu modal={false} onOpenChange={(o) => { setOpen(o); if (o) onOpen(); }}>
      <ContextMenuTrigger asChild>
        <div ref={trigger} data-row-menu="" className={className}>{children}</div>
      </ContextMenuTrigger>
      <ContextMenuContent
        className="menu"
        onKeyDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          backToList(trigger.current);
          flush();
        }}
      >
        <PickContext.Provider value={pick}>{open && <Entries entries={entries()} />}</PickContext.Provider>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** A ⋯ button and its dropdown: "md" for a page's title block, "sm" for a row. */
export function Overflow({ label, entries, size = "sm", className }: { label: string; entries: readonly Entry[]; size?: "sm" | "md"; className?: string }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [pick, flush] = usePick("dropdown");
  return (
    <DropdownMenu modal={false}>
      <Tip label={label}>
        <DropdownMenuTrigger asChild>
          <button
            ref={trigger}
            type="button"
            tabIndex={-1}
            aria-label={label}
            className={cn("overflow-trigger flex shrink-0 items-center justify-center rounded-md text-cf-text-muted", size === "md" ? "size-7 md" : "size-6", className)}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <Ellipsis />
          </button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent
        align="end"
        className="menu"
        onKeyDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          backToList(trigger.current, trigger.current);
          flush();
        }}
      >
        <PickContext.Provider value={pick}><Entries entries={entries} /></PickContext.Provider>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** An installed app's icon, or `Fallback` when it has none. */
function AppIcon({ app, fallback: Fallback }: { app: App | undefined; fallback: typeof Folder }) {
  if (!app?.icon) return <Fallback aria-hidden />;
  return (
    <svg viewBox="0 0 64 64" width={16} height={16} aria-hidden className="shrink-0">
      <image href={app.icon} width={64} height={64} />
    </svg>
  );
}

export function FinderIcon() {
  const finder = useApps().find((a) => a.bundleId === FINDER);
  return <AppIcon app={finder} fallback={Folder} />;
}

/** Finder, the installed editors with their icons, then Terminal. */
function OpenInList({ target }: { target: OpenInTarget }) {
  const apps = useApps();
  const terminal = target.terminal;
  return (
    <>
      <MenuItem onSelect={target.reveal}><FinderIcon />Finder</MenuItem>
      {apps.filter((a) => a.bundleId !== FINDER).map((a) => (
        <MenuItem key={a.bundleId} onSelect={() => target.openWith(a.bundleId)}>
          <AppIcon app={a} fallback={SquareArrowOutUpRight} />
          {a.name}
        </MenuItem>
      ))}
      {terminal && (
        <>
          <Separator />
          <MenuItem onSelect={terminal}>Terminal</MenuItem>
        </>
      )}
    </>
  );
}

function Separator() {
  const { Separator } = PARTS[useContext(PickContext).kind];
  return <Separator />;
}

const onMore = (t: EventTarget | null): boolean => t instanceof Element && t.closest("[data-open-in-more]") !== null;

/**
 * "Open in Finder" as a split item: a click (or Enter, Space) reveals the folder and closes the
 * menu; its › block at the right opens the Open in list (hover there, a click, or ArrowRight).
 */
function OpenInSplitItem({ target }: { target: OpenInTarget }) {
  const ctx = useContext(PickContext);
  const { Sub, SubTrigger, SubContent } = PARTS[ctx.kind];
  const [open, setOpen] = useState(false);
  const reveal = (from: HTMLElement) => {
    if (!open) return ctx.close(target.reveal, from);
    // A submenu still open would take the Escape that closes the menu: close it first.
    setOpen(false);
    requestAnimationFrame(() => ctx.close(target.reveal, from));
  };
  return (
    <Sub open={open} onOpenChange={setOpen}>
      <SubTrigger
        chevron={false}
        className="open-in-item"
        onPointerMove={(e) => {
          if (e.pointerType !== "mouse" || onMore(e.target)) return;
          e.preventDefault();
          if (open) setOpen(false);
          if (document.activeElement !== e.currentTarget) e.currentTarget.focus({ preventScroll: true });
        }}
        onClick={(e) => {
          if (onMore(e.target)) return;
          e.preventDefault();
          reveal(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          reveal(e.currentTarget);
        }}
      >
        Open in Finder
        <span data-open-in-more="" className="open-in-more ml-auto flex shrink-0 items-center justify-center text-cf-text-muted" aria-hidden>
          <ChevronRight className="size-4" />
        </span>
      </SubTrigger>
      <SubContent className="menu-open-in">
        <OpenInList target={target} />
      </SubContent>
    </Sub>
  );
}

/**
 * A Details row's Open in Finder: "Open in Finder" reveals the folder (`compact`: the icon alone,
 * named by its tooltip), its ⋯ opens the Open in list.
 */
export function OpenInSplit({ target, compact }: { target: OpenInTarget; compact: boolean }) {
  const more = useRef<HTMLButtonElement>(null);
  const [pick, flush] = usePick("dropdown");
  return (
    <span className="split inline-flex min-w-0 items-center">
      <Tip label={compact ? "Open in Finder" : null}>
        <button type="button" tabIndex={-1} className="split-main inline-flex min-w-0 items-center gap-1.5 text-body-sm text-cf-text-secondary" aria-label="Open in Finder" onClick={target.reveal}>
          <FinderIcon />
          {!compact && <span className="truncate">Open in Finder</span>}
        </button>
      </Tip>
      <DropdownMenu modal={false}>
        <Tip label="Open in…">
          <DropdownMenuTrigger asChild>
            <button ref={more} type="button" tabIndex={-1} className="split-more flex shrink-0 items-center justify-center text-cf-text-muted" aria-label="Open in options">
              <Ellipsis aria-hidden />
            </button>
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent
          align="end"
          className="menu-open-in"
          onKeyDown={(e) => e.stopPropagation()}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            backToList(more.current, more.current);
            flush();
          }}
        >
          <PickContext.Provider value={pick}><OpenInList target={target} /></PickContext.Provider>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}
