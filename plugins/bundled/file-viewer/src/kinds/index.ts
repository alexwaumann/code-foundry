import type { FileInfo } from "@cf/view";
import { image, svg } from "./image.js";
import { json } from "./json.js";
import type { Kind } from "./kind.js";
import { log } from "./log.js";
import { markdown } from "./markdown.js";
import { audio, video } from "./media.js";
import { mermaid } from "./mermaid.js";
import { pdf } from "./pdf.js";
import { table } from "./table.js";

/** The first that shows a file is its kind. A file of none is text, drawn as code. */
const kinds: readonly Kind[] = [markdown, mermaid, svg, image, pdf, video, audio, log, table, json];

export const kindOf = (file: FileInfo) => kinds.find((kind) => kind.shows(file)) ?? null;
