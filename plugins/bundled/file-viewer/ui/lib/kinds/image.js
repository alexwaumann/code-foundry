import { jsx as _jsx } from "react/jsx-runtime";
import { endsIn } from "./kind.js";
function Picture({ file, content, onDetails, onBroken }) {
    return _jsx("div", { className: "picture", children: _jsx("img", { src: content.url, alt: file.path, onError: onBroken, onLoad: ({ currentTarget: img }) => onDetails(`${img.naturalWidth} × ${img.naturalHeight}`) }) });
}
export const image = { id: "image", read: "address", shows: (file) => file.media === "image", fills: true, Body: Picture };
export const svg = { ...image, id: "svg", shows: endsIn("svg"), look: "Image", language: "xml" };
