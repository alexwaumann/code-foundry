import type { ReactNode } from "react";
import type { TaskItem } from "@/lib/taskItems";
import { FolderImage } from "./markdownFolder";
import { localPath, openLink } from "./markdownLinks";
import { PathCode, PathsOf } from "./markdownPaths";
import { MarkdownText } from "./MarkdownText";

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
  /**
   * The folder that the text's file is in, absolute or with ~. The document then works as it does
   * in the app: a link to a file opens it, at the lines that "#L28-L35" names, one to the web
   * opens in the browser and one to a heading goes there. An image shows from the disk or the
   * web, as wide as its HTML says, and sanitized GitHub HTML is let in. A heading's id is its
   * anchor after "user-content-". What the other properties decide goes before this.
   */
  base?: string;
  /**
   * With `base`, the checkout the document is in, absolute or with ~, such as a file view's
   * `worktreePath`. Inline code that is a path, as `src/main.go:12`, is a chip that opens the
   * file at its line, once the app has said that it shows what is there: a relative one beside
   * the document, else from here. Only spans on screen are asked about, many in one call.
   */
  checkout?: string;
  /** Why a link or a path that `base` follows did not open, such as a file that is gone. "" when another one is pressed. */
  onLinkError?: (error: string) => void;
}

const folder = { Image: FolderImage, localPath, openLink, PathCode, PathsOf };

/**
 * GFM for packaged pages: bare elements, for the page's own style. In an element with the class
 * `cf-markdown` a text looks as the app's File tab draws it: code blocks with their colours,
 * their language and a Copy button, framed tables. The parser loads only when a page renders
 * Markdown, the colours only with a code block that has some.
 */
export function Markdown(props: MarkdownProps) {
  return <MarkdownText {...props} folder={folder} />;
}
