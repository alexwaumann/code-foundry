import { lazy, Suspense } from "react";
import type { LineRange } from "./code/place";

export type { LineRange } from "./code/place";

export interface CodeProps {
  /** The file's path. Its ending gives the language, and the reader's place is kept under it. Another one is another file. */
  name: string;
  /** The whole file. When it changes, the line at the top of the box stays there. */
  text: string;
  /** The language when the path does not tell it, such as "xml" for an SVG. One that is not known is drawn as plain text. */
  language?: string;
  /** Break long lines instead of scrolling sideways. A file with a line over 50,000 characters always scrolls. */
  wrap?: boolean;
  /** Lines to tint. They count in `text`, so change both together. */
  marked?: LineRange | null;
  /** Scrolls to the marked lines each time this value changes. The place kept for a file knows the last one it followed, so a page that comes back does not jump. */
  reveal?: string | number;
  /** Lets the reader select lines, by their numbers or by their text. Gets the selected lines, null once there are none. */
  onSelect?: (lines: LineRange | null) => void;
  /** Gets the line at the top of the box each time the reader's place is kept, such as after a scroll. For an editor to open where the reader is. */
  onTop?: (line: number) => void;
  /**
   * Makes it the app's editor of `text`, in place: the reader's place stays. Its code loads the
   * first time. `useUnsavedText` gives one, for the file of the view's own tab.
   */
  edit?: CodeEdit | null;
  /** Fills its parent, up to the height of the page, and scrolls inside. */
  className?: string;
}

/** What makes `Code` an editor. */
export interface CodeEdit {
  /** Gets the whole text after each change the user makes. */
  onChange: (text: string) => void;
  /**
   * Another value starts the document over from `text`, without the undo history: after a
   * discard, a reload or another tab's text taken. While it stays, the document is the user's:
   * a new `text` changes nothing in it, and a `Code` drawn again for the same file goes on with
   * it and its undo history.
   */
  revision: number;
  /** Gets what gives the editor the keyboard, once it is up, and null when it goes. */
  ref?: (editor: CodeEditor | null) => void;
}

/** The editor of a `Code`. */
export interface CodeEditor {
  /**
   * Takes the keyboard. With a line, counted from 1, the caret goes to its end and the line comes
   * into view. Without, the caret is where it was, or at the top line in view, and nothing scrolls.
   */
  focus(line?: number): void;
}

const Body = lazy(() => import("./code/CodeBody"));

/** A file as the app's viewer draws it. The highlighter loads with the first one, a language with its first file. */
export function Code(props: CodeProps) {
  return <Suspense fallback={<span role="status" data-cf-loading>Loading code…</span>}><Body {...props} /></Suspense>;
}
