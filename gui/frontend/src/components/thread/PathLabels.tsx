import { useState, type ReactNode } from "react";
import { Groups, type Group } from "./usePathLabel";

/** One scope across all blocks of a reply, including the growing last block. */
export function PathLabels({ children }: { children: ReactNode }) {
  const [groups] = useState(() => new Map<string, Group>());
  return <Groups.Provider value={groups}>{children}</Groups.Provider>;
}
