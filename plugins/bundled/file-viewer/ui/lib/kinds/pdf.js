import { jsx as _jsx } from "react/jsx-runtime";
import { useEffect, useRef, useState } from "react";
import { FileWarning } from "@cf/icons";
import { State } from "../states.js";
const vendor = (name) => new URL(`../../vendor/${name}`, import.meta.url).href;
let library;
// A page may not start a worker, so PDF.js runs its worker's code on the page's own thread.
function load() {
    return library ??= import(vendor("pdf.min.mjs")).then((js) => {
        js.GlobalWorkerOptions.workerSrc = vendor("pdf.worker.min.mjs");
        return js;
    });
}
/** Drawn when it comes near the view. Far from it the pixels go, and the space stays. */
function Sheet({ pdf, n, shape }) {
    const canvas = useRef(null);
    const [ratio, setRatio] = useState(shape);
    useEffect(() => {
        const el = canvas.current;
        let drawing;
        let near = false;
        async function draw() {
            const page = await pdf.getPage(n);
            if (!near)
                return;
            const full = page.getViewport({ scale: 1 });
            const viewport = page.getViewport({ scale: el.clientWidth * Math.min(2, devicePixelRatio) / full.width });
            setRatio(full.width / full.height);
            el.width = Math.floor(viewport.width);
            el.height = Math.floor(viewport.height);
            drawing = page.render({ canvas: el, viewport });
            await drawing.promise;
        }
        function drop() {
            near = false;
            drawing?.cancel();
            drawing = undefined;
            el.width = el.height = 0;
        }
        const observer = new IntersectionObserver((entries) => {
            const now = entries.at(-1).isIntersecting;
            if (now === near)
                return;
            if (!now)
                return drop();
            near = true;
            draw().catch(() => { }); // Cancelled, or a page that cannot be drawn and stays blank.
        }, { rootMargin: "100% 0px" });
        observer.observe(el);
        return () => { observer.disconnect(); drop(); };
    }, [pdf, n]);
    return _jsx("canvas", { ref: canvas, className: "sheet", role: "img", "aria-label": `Page ${n}`, style: { aspectRatio: ratio } });
}
function Pages({ file, content, onDetails, onBroken }) {
    const [open, setOpen] = useState();
    useEffect(() => {
        let live = true;
        let task;
        async function start() {
            const js = await load();
            if (!live)
                return;
            // Only the parts of the file that the pages in view need.
            task = js.getDocument({ url: content.url, useSystemFonts: true, disableAutoFetch: true, disableStream: true });
            const pdf = await task.promise;
            const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
            if (!live)
                return;
            setOpen({ pdf, shape: first.width / first.height });
            onDetails(`${pdf.numPages} ${pdf.numPages === 1 ? "page" : "pages"}`);
        }
        start().catch(() => { if (live) {
            setOpen("failed");
            onBroken();
        } });
        return () => { live = false; void task?.destroy(); };
    }, [content.url, onDetails, onBroken]);
    if (open === "failed")
        return _jsx(State, { icon: FileWarning, title: "This PDF cannot be shown", detail: file.path });
    if (!open)
        return null;
    return _jsx("div", { className: "sheets", children: Array.from({ length: open.pdf.numPages }, (_, i) => _jsx(Sheet, { pdf: open.pdf, n: i + 1, shape: open.shape }, i)) });
}
export const pdf = { id: "pdf", read: "address", shows: (file) => file.media === "pdf", Body: Pages };
