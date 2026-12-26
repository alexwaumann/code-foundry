import type { ComponentType } from "react";
import type { FileInfo } from "@cf/view";

/** What the viewer read of a file for a body, by the kind's `read`. */
export interface Content {
  /** For "text" and "end". */
  text: string;
  /** The text is all of the file. */
  whole: boolean;
  /** For "address": goes in `src`, or to a library that loads by address. */
  url: string;
}

export interface BodyProps {
  file: FileInfo;
  content: Content;
  wrap: boolean;
  /** Puts something in the header beside the size: "3 pages". */
  onDetails: (text: string) => void;
  /** The address did not load. Asks for another, once for each version of the file. */
  onBroken: () => void;
  onSource: () => void;
  /** Reads the file again from the start: another watch, another address. */
  onRetry: () => void;
  /** Says in the tab what went wrong, such as with a link. "" takes it away. */
  onProblem: (text: string) => void;
  /** What Copy contents copies in this look, made when it is pressed: a table in the order shown.
   * Null, and when the body goes, the file's text. */
  onCopy: (copy: (() => string) | null) => void;
}

/** What the header's second row draws for a look beside its switch, such as a log's levels. */
export interface ControlsProps {
  file: FileInfo;
  content: Content;
}

/** One way to show a file. Add a file beside this one and name it in index.ts. */
export interface Kind {
  id: string;
  shows: (file: FileInfo) => boolean;
  /** What the body needs: the text from its start, the last part of it as it grows, or an address. */
  read: "text" | "end" | "address";
  Body: ComponentType<BodyProps>;
  /** Names this look in the switch beside Source. A file that is no text has no such switch. */
  look?: string;
  /** The language of its source, when the file's name does not tell it. */
  language?: string;
  /** Opened at a line, the file still shows this way. Others show their source there. */
  keepsLook?: boolean;
  /** The body breaks long lines when the reader wants it. */
  wraps?: boolean;
  /** What the header says of the file in this look in place of its lines: "12 rows · 3 columns". */
  meta?: (content: Content, file: FileInfo) => string;
  /** Takes a text file that no kind shows by its name, by what is in it, such as terminal output.
   * It is read as text, so give it `read: "text"`. Keep it to one quick look at the text. */
  sniff?: (text: string, file: FileInfo) => boolean;
  /** Its own controls in the header. They and the body keep what they share in `useDraft` or
   * `useSharedPreference`. */
  Controls?: ComponentType<ControlsProps>;
  /** The controls take a row of their own under the switch, as a log's levels do. */
  controlsBelow?: boolean;
  /** The body fills the tab and scrolls inside. Others make the page as long as they are, and the
   * app then keeps the reader's place. */
  fills?: boolean;
  /** False: no Open in editor, for a file that an editor would not show, such as a video. */
  editor?: false;
}

/** Whether the file's name ends in one of these: endsIn("md", "mdx"). */
export function endsIn(...endings: string[]) {
  return (file: FileInfo) => endings.includes(file.path.slice(file.path.lastIndexOf(".") + 1).toLowerCase());
}
