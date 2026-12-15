import { jsx as _jsx } from "react/jsx-runtime";
import { useCallback } from "react";
import { Markdown } from "@cf/view";
import { useAddress } from "../useFile.js";
import { folder, localPath } from "../paths.js";
import { endsIn } from "./kind.js";
/** A picture beside the document. One on the web is its own address. */
function Picture({ src, alt, base }) {
    const path = localPath(src);
    const { url } = useAddress(path, { base });
    const address = path === null ? src : url;
    return address ? _jsx("img", { src: address, alt: alt }) : _jsx("span", { className: "missing-image text-caption", children: alt || src });
}
/** Lets every address through to Picture. `image` alone hears only of those on the web. */
const asWritten = (src) => src;
function Document({ file, content }) {
    const base = folder(file.path);
    const image = useCallback((src, alt) => _jsx(Picture, { src: src, alt: alt, base: base }, src), [base]);
    return _jsx("article", { className: "cf-markdown document", children: _jsx(Markdown, { text: content.text, resolveImage: asWritten, image: image }) });
}
export const markdown = { id: "markdown", look: "Rendered", read: "text", shows: endsIn("md", "markdown", "mdx"), keepsLook: true, Body: Document };
