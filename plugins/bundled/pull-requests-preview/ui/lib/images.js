import { jsx as _jsx } from "react/jsx-runtime";
import { useEffect, useRef, useState } from "react";
import { view } from "@cf/view";
// Keep slots free for actions and other reads. A long virtualized
// discussion often has dozens of comments from the same few authors.
const pending = new Map();
const cached = new Map();
const queue = [];
let active = 0;
let bytes = 0;
async function load(url, repo, number) {
    if (active >= 3)
        await new Promise(resume => queue.push(resume));
    active++;
    try {
        const result = await view.read("pr.image", { repo, number, url });
        if (!result.ok || result.asked || result.exitCode)
            return "";
        const src = "data:" + result.data.mime + ";base64," + result.data.contents;
        while (cached.size && bytes + src.length > 4 * 1024 * 1024) {
            const key = cached.keys().next().value;
            bytes -= cached.get(key).length;
            cached.delete(key);
        }
        cached.set(url, src);
        bytes += src.length;
        return src;
    }
    finally {
        active--;
        queue.shift()?.();
    }
}
function Picture({ url, alt, avatar }) {
    const anchor = useRef(null);
    const [src, setSrc] = useState(cached.get(url));
    const [failed, fail] = useState(false);
    useEffect(() => {
        const state = view.getSnapshot();
        const { repo, number } = state?.model ?? {};
        if (!url || !repo || !number || !state?.reads.includes("pr.image") || src !== undefined)
            return;
        let alive = true;
        const observer = new IntersectionObserver(entries => {
            if (!entries.some(e => e.isIntersecting))
                return;
            observer.disconnect();
            const request = pending.get(url) ?? load(url, repo, number).catch(() => "").finally(() => pending.delete(url));
            pending.set(url, request);
            void request.then(value => { if (alive)
                setSrc(value); });
        }, { rootMargin: "200px" });
        observer.observe(anchor.current);
        return () => { alive = false; observer.disconnect(); };
    }, [url, src]);
    return _jsx("span", { ref: anchor, className: avatar ? "avatar" : "attachment", "aria-hidden": avatar, children: src && !failed ? _jsx("img", { src: src, alt: avatar ? "" : alt, decoding: "async", onError: () => fail(true) }) :
            avatar ? alt.charAt(0).toUpperCase() || "?" : alt || "Image unavailable" });
}
export function Avatar({ login, url = "" }) {
    return _jsx(Picture, { avatar: true, url: url, alt: login }, url);
}
export function attachment(url, alt) {
    return _jsx(Picture, { url: url, alt: alt }, url);
}
