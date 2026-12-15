import { jsx as _jsx } from "react/jsx-runtime";
import { Markdown } from "@cf/view";
import { folder } from "../paths.js";
import { endsIn } from "./kind.js";
function Document({ file, content, onProblem }) {
    return _jsx("article", { className: "cf-markdown document", children: _jsx(Markdown, { text: content.text, base: folder(file.path), onLinkError: onProblem }) });
}
export const markdown = { id: "markdown", look: "Rendered", read: "text", shows: endsIn("md", "markdown", "mdx"), keepsLook: true, Body: Document };
