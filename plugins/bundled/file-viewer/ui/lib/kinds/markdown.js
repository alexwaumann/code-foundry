import { jsx as _jsx } from "react/jsx-runtime";
import { useCallback, useRef } from "react";
import { Markdown, view } from "@cf/view";
import { useAddress } from "../useFile.js";
import { anchor, decoded, folder, linkLines, localPath } from "../paths.js";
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
function toHeading(document, name) {
    const headings = [...document?.querySelectorAll("h1, h2, h3, h4, h5, h6") ?? []];
    headings.find((heading) => anchor(heading.textContent ?? "") === decoded(name).toLowerCase())?.scrollIntoView();
}
function Document({ file, content, act }) {
    const document = useRef(null);
    const base = folder(file.path);
    const image = useCallback((src, alt) => _jsx(Picture, { src: src, alt: alt, base: base }, src), [base]);
    const toWeb = useCallback((url) => void act(view.invoke("url.open", { url })), [act]);
    // Undefined leaves an address on the web to onLink. One of another kind, such as mailto:, is plain text.
    const link = useCallback((href) => {
        if (href.startsWith("#"))
            return () => toHeading(document.current, href.slice(1));
        const path = localPath(href);
        return path === null ? undefined : () => void act(view.invoke("file.open", { path, base, ...linkLines(href) }));
    }, [act, base]);
    return _jsx("article", { ref: document, className: "cf-markdown document", children: _jsx(Markdown, { text: content.text, resolveImage: asWritten, image: image, resolveLink: link, onLink: toWeb }) });
}
export const markdown = { id: "markdown", look: "Rendered", read: "text", shows: endsIn("md", "markdown", "mdx"), keepsLook: true, Body: Document };
