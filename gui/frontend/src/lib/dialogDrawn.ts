import { createContext, useContext, useState } from "react";

/**
 * Whether the dialog around is open (components/ui/dialog.tsx provides it). A closing dialog draws
 * what it drew last while open: DialogContent does that for its own props and children, and
 * useDrawnValue for what a component inside it reads from a store itself. Here rather than in
 * dialog.tsx, which plugins' pages get whole (pagelib/ui.ts).
 */
export const DialogOpenContext = createContext<boolean | undefined>(undefined);

/**
 * value as the dialog drew it last while open, once the dialog closes, or while `hold`: say once
 * its action has begun, which changes what the value is read from (the space it removes).
 */
export function useDrawnValue<T>(value: T, hold = false): T {
  const live = useContext(DialogOpenContext) !== false && !hold;
  const [drawn, setDrawn] = useState(value);
  // Kept during render, as React's own pattern for a value from an earlier render.
  if (live && !Object.is(drawn, value)) setDrawn(value);
  return live ? value : drawn;
}
