import type { FileInfo } from "@cf/view";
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

/** The kind that takes a text of no kind by what is in it, if one does. */
export const kindIn = (file: FileInfo, text: string) => kinds.find((kind) => kind.sniff?.(text, file)) ?? null;
