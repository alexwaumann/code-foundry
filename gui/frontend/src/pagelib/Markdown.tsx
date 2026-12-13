import { lazy, Suspense, type ReactNode } from "react";
import type { TaskItem } from "@/lib/taskItems";

export interface MarkdownProps {
  text: string;
  /** Opt in to sanitized GitHub HTML and render images through an authorized source. */
  image?: (src: string, alt: string) => ReactNode;
  /** Receives the original source item and the desired value. No implicit writes. */
  onTask?: (item: TaskItem, checked: boolean) => void;
  /** Checkbox values for this source while waiting for a fresh snapshot. */
  taskOverrides?: ReadonlyMap<number, boolean>;
  /** HTTP(S) links remain inert until the author handles them. */
  onLink?: (url: string) => void;
  /** Optional HTTP(S) base for resolving relative links. */
  linkBase?: string;
  /** Separate handler for a command/control click. */
  onExternalLink?: (url: string) => void;
}

const Body = lazy(() => import("./MarkdownBody"));

/** GFM for packaged pages. The parser loads only when a page renders Markdown. */
export function Markdown(props: MarkdownProps) {
  return <Suspense fallback={<span role="status" data-cf-loading>Loading Markdown…</span>}><Body {...props} /></Suspense>;
}
