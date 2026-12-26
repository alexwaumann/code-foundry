import type { FileInfo } from "@cf/view";
import { seldomText } from "../paths.js";
import { image, svg } from "./image.js";
import { json } from "./json.js";
import { jsonl } from "./jsonl.js";
import type { Kind } from "./kind.js";
import { log, output, terminal } from "./log.js";
import { markdown } from "./markdown.js";
import { audio, video } from "./media.js";
import { mermaid } from "./mermaid.js";
import { patch } from "./patch.js";
import { pdf } from "./pdf.js";
import { table } from "./table.js";

/** The first that shows a file is its kind. A file of none is text, drawn as code, unless a kind
 * takes it by what is in it. */
const kinds: readonly Kind[] = [markdown, mermaid, svg, image, pdf, video, audio, log, output, table, json, jsonl, patch, terminal];

export const kindOf = (file: FileInfo) => kinds.find((kind) => kind.shows(file)) ?? null;

/** The file is read as text from its start: by its kind, or as text of none. */
export function readsStart(file: FileInfo): boolean {
  const kind = kindOf(file);
  return file.exists && !file.dir && (!kind || kind.read === "text");
}

/**
 * readsStart by the name alone, before the stat says what the file is: a kind of the name that
 * reads text, or none and a name that is not of media or a binary. Only a guess, which lets the
 * read start beside the stat: the stat then decides.
 */
export function readsStartByName(path: string): boolean {
  const kind = kindOf({ path } as FileInfo);
  return kind ? kind.read === "text" : !seldomText(path);
}

/** The kind that takes a text of no kind by what is in it, if one does. */
export const kindIn = (file: FileInfo, text: string) => kinds.find((kind) => kind.sniff?.(text, file)) ?? null;
