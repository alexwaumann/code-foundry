import { create } from "zustand";

export type PageMenuItem = { id: string; label: string; disabled: boolean; copy?: string };
interface Contribution {
  items: PageMenuItem[];
  select: (id: string) => void;
  owner: string;
}
interface Switch {
  title: string;
  run: () => void;
}
interface TabMenu {
  fallback?: Switch;
  contribution?: Contribution;
}

// Only mounted tabs own entries. A background view never publishes actions.
// Keep host recovery and document contributions independent of one another.
export const useMenus = create<ReadonlyMap<string, TabMenu>>(() => new Map());

export function bindTabMenu<K extends keyof TabMenu>(tabId: string, key: K, value: Required<TabMenu>[K]) {
  const update = (entry: TabMenu) => {
    const next = new Map(useMenus.getState());
    if (entry.fallback || entry.contribution) next.set(tabId, entry);
    else next.delete(tabId);
    useMenus.setState(next, true);
  };
  update({ ...useMenus.getState().get(tabId), [key]: value });
  return () => {
    const entry = useMenus.getState().get(tabId);
    if (entry?.[key] !== value) return;
    const next = { ...entry };
    if (key === "fallback") delete next.fallback;
    else delete next.contribution;
    update(next);
  };
}

export function parseMenu(value: unknown): PageMenuItem[] | null {
  if (!Array.isArray(value) || value.length > 12) return null;
  const items: PageMenuItem[] = [];
  for (const item of value as unknown[]) {
    if (!item || typeof item !== "object" || !("id" in item) || !("label" in item)) return null;
    const { id, label } = item;
    if (typeof id !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/.test(id) || items.some(i => i.id === id) ||
        typeof label !== "string" || !label.trim() || label.length > 80 || /[\p{Cc}\p{Cf}]/u.test(label) ||
        ("disabled" in item && typeof item.disabled !== "boolean")) return null;
    const copy = "copy" in item ? item.copy : undefined;
    if (copy !== undefined && (typeof copy !== "string" || copy.length > 1000)) return null;
    items.push({ id, label: label.trim(), disabled: "disabled" in item && item.disabled === true, ...(copy && { copy }) });
  }
  return items;
}
