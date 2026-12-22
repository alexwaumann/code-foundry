import { lazy, Suspense, type ReactNode } from "react";
import type { FileChange } from "./operations";

/** "base" is how the file was and "head" how it is, as in "git.compare". */
export type LineSide = "base" | "head";

/** Lines of a file on one side, counted from 1, both ends included. */
export interface DiffLines {
  path: string;
  side: LineSide;
  start: number;
  end: number;
  /** The side of `end`, when it is not that of `start`. */
  endSide?: LineSide;
}

/** What the reader selected. */
export interface DiffSelection extends DiffLines {
  /** The lines as a patch has them, each with its "+", "-" or space. */
  text: string;
}

/** Something of the page's own under a line, such as a note. */
export interface DiffInsert {
  path: string;
  side: LineSide;
  line: number;
  /** Tells it from the others of its line. */
  key?: string;
  content: ReactNode;
}

/**
 * One file of a diff. Its contents are the two sides or a patch. Without either it is drawn as
 * loading, and `load` is called once it comes into view.
 *
 * A file that "git.compare" gives is one, with `base` and `head` still to come, and those that
 * `useComparison` and `usePullRequestDiff` give are complete.
 */
export interface DiffFile {
  /** Where it is now. One that was deleted: where it was. */
  path: string;
  /** Where it was, if it was renamed or copied. */
  oldPath?: string;
  status?: FileChange;
  /** Git's modes of the two sides, if they differ: "100644" and "100755" for a file that became executable. */
  baseMode?: string;
  headMode?: string;
  /** Lines, shown until the diff itself is there to count. */
  added?: number;
  deleted?: number;
  /** The whole text of a side, or null if the file was not there. */
  base?: string | null;
  head?: string | null;
  /** The file's part of a patch, in place of the sides. */
  patch?: string;
  /** Not text, so there is nothing to draw. */
  binary?: boolean;
  /** A repository inside the checkout. */
  submodule?: boolean;
  /** The sides are only the beginning of the file. */
  truncated?: boolean;
  /** Why the contents could not be read. Shown with a Retry button if there is a `load`. */
  error?: string;
  /** Reads the contents, which then come as another `files`. Called once for each function when the file comes into view, and by Retry. Leave it out when there is nothing to read. */
  load?: () => void;
  /** Resolves to the whole text of the head side, for the lines that a patch leaves out. */
  expand?: () => Promise<string>;
}

interface Shown {
  /** What is compared, such as "Local changes" or a commit. The reader's place and folded files are kept under it, and a screen reader says it. Another one is another diff. */
  name: string;
  /** Old and new side by side, in place of one column. */
  split?: boolean;
  /** Break long lines instead of scrolling sideways. A diff with a line over 50,000 characters always scrolls. */
  wrap?: boolean;
  /** Show the lines that did not change too, all of them. A patch's file is read for them with its `expand`, once it comes into view. */
  whole?: boolean;
  /** False leaves out the row with the path above each file: for one file whose name the page shows itself. */
  header?: boolean;
  /** Something at the right end of a file's row, such as a button. */
  actions?: (file: DiffFile) => ReactNode;
  /** Files that are folded, or open, whatever the reader did, by path. The reader folds and opens all others. */
  folded?: Readonly<Record<string, boolean>>;
  /** The reader folds or opens a file, also one that `folded` decides. */
  onFold?: (path: string, folded: boolean) => void;
  /** Lines to tint, or the path of a file. */
  marked?: DiffLines | { path: string } | null;
  /** Scrolls to what is marked each time this value changes. The place that is kept knows the last one it followed, so a page that comes back does not jump. */
  reveal?: string | number;
  /** Lets the reader select lines, by their numbers or by their text. Gets the selected lines, null once there are none. */
  onSelect?: (lines: DiffSelection | null) => void;
  /** Gets what is at the top of the box each time the reader's place is kept, such as after a scroll. Without a line it is the file's own row. */
  onTop?: (at: { path: string; side?: LineSide; line?: number }) => void;
  /** What to draw under lines. One whose line is not shown is not either. */
  inserts?: readonly DiffInsert[];
  /** Fills its parent, up to the height of the page, and scrolls inside. */
  className?: string;
}

export type DiffProps = Shown & (
  /** The files in their order. When they change, the line at the top of the box stays there. Undefined: loading. */
  | { files: readonly DiffFile[] | undefined; patch?: never }
  /** Or the text of a patch, of one file or many. */
  | { patch: string | undefined; files?: never }
);

const Loading = () => <span role="status" data-cf-loading>Loading diff…</span>;
const Body = lazy(() => import("./code/DiffBody"));

/** A diff as the app draws it, of one file or many. The highlighter loads with the first one, a language with its first file. */
export function Diff(props: DiffProps) {
  if (!props.files && props.patch === undefined) return <Loading />;
  return <Suspense fallback={<Loading />}><Body {...props} /></Suspense>;
}
