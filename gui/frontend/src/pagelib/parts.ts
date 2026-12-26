/** The parts that draw `Code`, `Diff` and `Markdown`, which a page loads once. */
import type { CodeProps } from "./Code";
import type { DiffProps } from "./Diff";
import type { BodyProps } from "./MarkdownBody";
import { part } from "./part";

export const codeBody = part<CodeProps>(() => import("./code/CodeBody"));
export const diffBody = part<DiffProps>(() => import("./code/DiffBody"));
export const markdownBody = part<BodyProps>(() => import("./MarkdownBody"));
