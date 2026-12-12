import { createContext } from "react";
import type { PublishedTheme } from "@/api/ui";

/** Only the offscreen surface receives this provider. The document ID
 * always comes from NativePage, never from the plugin. */
export type PagePaint = { documentId: string; version: number; overflow: number; overflowX: number } | { error: string };
export interface PageCapture {
  theme: PublishedTheme;
  publish: (result: PagePaint | null) => void;
}

export const PageCaptureContext = createContext<PageCapture | null>(null);
