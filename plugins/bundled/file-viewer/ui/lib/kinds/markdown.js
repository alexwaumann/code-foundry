import { jsx as _jsx } from "react/jsx-runtime";
import { Markdown, useView } from "@cf/view";
import { folder } from "../paths.js";
import { endsIn } from "./kind.js";
function Document({ file, content, onProblem }) {
    // A path in code such as `src/main.go` is from the checkout's top, as the app's File tab reads it.
    const checkout = useView()?.model.worktreePath;
    return _jsx("article", { className: "cf-markdown document", children: _jsx(Markdown, { text: content.text, base: folder(file.path), ...(checkout && { checkout }), onLinkError: onProblem }) });
}
export const markdown = { id: "markdown", look: "Rendered", read: "text", shows: endsIn("md", "markdown", "mdx"), keepsLook: true, Body: Document };
