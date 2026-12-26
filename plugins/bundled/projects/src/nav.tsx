import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@cf/ui";

/**
 * The keyboard cursor over a page's rows, as the app's pages have it: the list holds the focus
 * and points at the cursor's row (aria-activedescendant). ↑/↓ or k/j, Home and End move; Enter or
 * Space opens the row; the ContextMenu key or Shift+F10 opens its menu.
 */
export interface NavItem {
  key: string;
  activate?: () => void;
}

interface Ctx {
  cursor: string | null;
  setCursor: (key: string) => void;
  activate: (key: string) => void;
  /** The row the cursor was moved to, owed a scroll into view. */
  owed: React.MutableRefObject<string | null>;
}

const NavContext = createContext<Ctx>({ cursor: null, setCursor: () => undefined, activate: () => undefined, owed: { current: null } });

export const navId = (key: string): string => `nav-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;

/**
 * `follow`: a key the cursor moves to once a list has it (a row asked for from outside); `onFollowed`
 * is called once it has.
 */
export function useNav(items: readonly NavItem[], follow: string | null = null, onFollowed?: () => void) {
  const [cursor, setCursorState] = useState<string | null>(null);
  const owed = useRef<string | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const has = (key: string | null) => key !== null && items.some((i) => i.key === key);
  const ready = follow !== null && has(follow);
  useLayoutEffect(() => {
    if (!ready || follow === null) return;
    owed.current = follow;
    setCursorState(follow);
    onFollowed?.();
    // oxlint-disable-next-line react/exhaustive-deps
  }, [ready, follow]);
  // No cursor until used, and none once its row went.
  const current = has(cursor) ? cursor : null;
  const ctx = useMemo<Ctx>(() => ({
    cursor: current,
    setCursor: (key) => setCursorState(key),
    activate: (key) => {
      setCursorState(key);
      itemsRef.current.find((i) => i.key === key)?.activate?.();
    },
    owed,
  }), [current]);

  const move = (to: string | undefined) => {
    if (!to) return;
    owed.current = to;
    setCursorState(to);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.nativeEvent.isComposing) return;
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      openRowMenu(e.currentTarget);
      return;
    }
    if (e.metaKey) return;
    const keys = items.map((i) => i.key);
    const at = current === null ? -1 : keys.indexOf(current);
    switch (e.key) {
      case "ArrowDown": case "j": move(keys[Math.min(keys.length - 1, at + 1)]); break;
      case "ArrowUp": case "k": move(keys[at < 0 ? keys.length - 1 : Math.max(0, at - 1)]); break;
      case "Home": move(keys[0]); break;
      case "End": move(keys.at(-1)); break;
      case "Enter": case " ": if (current !== null) items[at]?.activate?.(); break;
      default: return;
    }
    e.preventDefault();
  };
  return { ctx, onKeyDown, activeDescendant: current === null ? undefined : navId(current) };
}

/** Opens the cursor row's menu at the row's start, as a right-click there would. */
function openRowMenu(list: HTMLElement): void {
  const row = list.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
  const trigger = row?.closest<HTMLElement>("[data-row-menu]");
  if (!row || !trigger) return;
  const r = row.getBoundingClientRect();
  trigger.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 24, clientY: r.bottom }));
}

export function NavProvider({ value, children }: { value: Ctx; children: ReactNode }) {
  return <NavContext.Provider value={value}>{children}</NavContext.Provider>;
}

export const useNavCursor = () => useContext(NavContext).setCursor;
/** The cursor's row key: a virtualized list keeps that row drawn. */
export const useCursorKey = () => useContext(NavContext).cursor;

/**
 * One row. A click moves the cursor there (or opens it, with activateOnClick); a double-click opens
 * it. A `passive` row has no click: its menu holds what it does.
 */
export function NavRow({ navKey, className, children, activateOnClick = false, passive = false, onPointerMove, onPointerLeave }: {
  navKey: string;
  className?: string;
  children: ReactNode;
  activateOnClick?: boolean;
  passive?: boolean;
  onPointerMove?: () => void;
  onPointerLeave?: () => void;
}) {
  const { cursor, setCursor, activate, owed } = useContext(NavContext);
  const selected = cursor === navKey;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected && owed.current === navKey) {
      owed.current = null;
      ref.current?.scrollIntoView({ block: "nearest" });
    }
  }, [selected, navKey, owed]);
  return (
    <div
      ref={ref}
      id={navId(navKey)}
      role="option"
      aria-selected={selected}
      className={cn("nav-row cursor-default", selected && "selected text-cf-text", className)}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      onClick={passive ? undefined : () => (activateOnClick ? activate(navKey) : setCursor(navKey))}
      onDoubleClick={passive ? undefined : () => activate(navKey)}
    >
      {children}
    </div>
  );
}
