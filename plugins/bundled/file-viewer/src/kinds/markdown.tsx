import { Markdown, useView } from "@cf/view";
import { folder } from "../paths.js";
import { endsIn, type BodyProps, type Kind } from "./kind.js";

function Document({ file, content, onProblem }: BodyProps) {
  // A path in code such as `src/main.go` is from the checkout's top, as the app's File tab reads it.
  const checkout = useView()?.model.worktreePath;
  return <article className="cf-markdown document"><Markdown text={content.text} base={folder(file.path)} {...(checkout && { checkout })} onLinkError={onProblem} /></article>;
}

export const markdown: Kind = { id: "markdown", look: "Rendered", read: "text", shows: endsIn("md", "markdown", "mdx"), keepsLook: true, Body: Document };
