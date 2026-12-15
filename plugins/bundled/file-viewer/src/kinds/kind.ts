import type { ComponentType } from "react";
import type { FileInfo } from "@cf/view";
import type { useAct } from "../useAct.js";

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
  /** For an action of Code Foundry's: act(view.invoke("url.open", { url })). The viewer says what went wrong. */
  act: ReturnType<typeof useAct>["act"];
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
  /** The body fills the tab and scrolls inside. Others make the page as long as they are, and the
   * app then keeps the reader's place. */
  fills?: boolean;
}

/** Whether the file's name ends in one of these: endsIn("md", "mdx"). */
export function endsIn(...endings: string[]) {
  return (file: FileInfo) => endings.includes(file.path.slice(file.path.lastIndexOf(".") + 1).toLowerCase());
}
