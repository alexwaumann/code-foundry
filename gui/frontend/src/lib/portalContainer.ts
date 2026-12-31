/**
 * Where a menu, a select, a popover or a tooltip is portalled when it is not the document's body: in
 * a page's dialog over the whole app (pagelib/dialog.tsx), that dialog's own document, whose window
 * is the only place it can be drawn.
 */
import { createContext, useContext } from "react";

export const PortalContainerContext = createContext<HTMLElement | null>(null);

export function usePortalContainer(): HTMLElement | undefined {
  return useContext(PortalContainerContext) ?? undefined;
}
