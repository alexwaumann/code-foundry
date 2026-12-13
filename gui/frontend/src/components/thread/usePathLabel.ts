import { createContext, useContext, useEffect, useState } from "react";
import { fileName } from "@/lib/filePath";

export type Group = Map<(label: string) => void, string>;
export const Groups = createContext<Map<string, Group> | null>(null);

// Coalesce mounts and unmounts from one render. Count each distinct target
// once, so a list of references to different lines needs no extra prefix.
const queued = new Set<Group>();

function update(group: Group) {
  if (queued.has(group)) return;
  queued.add(group);
  queueMicrotask(() => {
    queued.delete(group);
    const paths = new Set(group.values());
    const counts = new Map<string, number>();
    if (paths.size > 1) {
      for (const path of paths) {
        for (let i = path.lastIndexOf("/"); i >= 0; i = i === 0 ? -1 : path.lastIndexOf("/", i - 1)) {
          const suffix = path.slice(i + 1);
          counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
        }
      }
    }
    for (const [notify, path] of group) {
      let i = path.lastIndexOf("/");
      while (i > 0 && (counts.get(path.slice(i + 1)) ?? 0) > 1) i = path.lastIndexOf("/", i - 1);
      notify(path.slice(i + 1));
    }
  });
}

/** Only verified siblings participate. Repeated references to one file share a label. */
export function usePathLabel(path: string | undefined, name: string) {
  const groups = useContext(Groups);
  const [label, setLabel] = useState(name);
  useEffect(() => {
    if (!path || !groups) return;
    const key = fileName(path);
    const group = groups.get(key) ?? new Map<(label: string) => void, string>();
    groups.set(key, group);
    group.set(setLabel, path);
    update(group);
    return () => {
      group.delete(setLabel);
      if (group.size) update(group);
      else groups.delete(key);
    };
  }, [groups, path]);
  return path && label.endsWith(name) ? label : name;
}
