import { Markdown } from "@cf/view";
import { folder } from "../paths.js";
import { endsIn, type BodyProps, type Kind } from "./kind.js";

function Document({ file, content, onProblem }: BodyProps) {
  return <article className="cf-markdown document"><Markdown text={content.text} base={folder(file.path)} onLinkError={onProblem} /></article>;
}

export const markdown: Kind = { id: "markdown", look: "Rendered", read: "text", shows: endsIn("md", "markdown", "mdx"), keepsLook: true, Body: Document };
