import { lazy, Suspense, type ReactNode } from "react";
import type { TaskItem } from "@/lib/taskItems";
import { copyText } from "./copyText";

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
  /**
   * Decides where a link goes, given its address as the source has it: `docs/setup.md`, `#usage`.
   * Return another address for `onLink` to get, a function to run on a click, or null for plain
   * text. Undefined leaves the link as it would be without this. Called while rendering.
   */
  resolveLink?: (href: string) => string | (() => void) | null | undefined;
  /**
   * Decides what an image shows, given its address as the source has it. Return the address to
   * load, such as a `data:` or `blob:` one made from a file you read, or null for its alt text.
   * Undefined leaves the image as it would be without this. Like `image`, it also lets
   * sanitized GitHub HTML in, for an `<img>`. Called while rendering.
   */
  resolveImage?: (src: string, alt: string) => string | null | undefined;
}

const Body = lazy(() => import("./MarkdownBody"));

/**
 * GFM for packaged pages: bare elements, for the page's own style. In an element with the class
 * `cf-markdown` a text looks as the app's File tab draws it: code blocks with their colours,
 * their language and a Copy button, framed tables. The parser loads only when a page renders
 * Markdown, the colours only with a code block that has some.
 */
export function Markdown(props: MarkdownProps) {
  return <Suspense fallback={<span role="status" data-cf-loading>Loading Markdown…</span>}><Body {...props} copy={copyText} /></Suspense>;
}
