import { useEffect, useRef, useState } from "react";
import { FileWarning } from "@cf/icons";
import { State } from "../states.js";
import type { BodyProps, Kind } from "./kind.js";

/** What is used of PDF.js, which is in ui/vendor. */
interface Viewport { width: number; height: number }
interface Page {
  getViewport(options: { scale: number }): Viewport;
  render(options: { canvas: HTMLCanvasElement; viewport: Viewport }): { promise: Promise<void>; cancel(): void };
  cleanup(): void;
}
interface Pdf { numPages: number; getPage(n: number): Promise<Page> }
interface PdfJs {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(options: object): { promise: Promise<Pdf>; destroy(): Promise<void> };
}

const vendor = (name: string) => new URL(`../../vendor/${name}`, import.meta.url).href;
let library: Promise<PdfJs> | undefined;

// A page may not start a worker, so PDF.js runs its worker's code on the page's own thread.
function load(): Promise<PdfJs> {
  return library ??= (import(vendor("pdf.min.mjs")) as Promise<PdfJs>).then((js) => {
    js.GlobalWorkerOptions.workerSrc = vendor("pdf.worker.min.mjs");
    return js;
  });
}

/** Drawn when it comes near the view. Far from it the pixels go, and the space stays. */
function Sheet({ pdf, n, shape }: { pdf: Pdf; n: number; shape: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ratio, setRatio] = useState(shape);
  useEffect(() => {
    const el = canvas.current!;
    let drawing: ReturnType<Page["render"]> | undefined;
    let near = false;
    async function draw() {
      const page = await pdf.getPage(n);
      if (!near) return;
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
      const now = entries.at(-1)!.isIntersecting;
      if (now === near) return;
      if (!now) return drop();
      near = true;
      draw().catch(() => {}); // Cancelled, or a page that cannot be drawn and stays blank.
    }, { rootMargin: "100% 0px" });
    observer.observe(el);
    return () => { observer.disconnect(); drop(); };
  }, [pdf, n]);
  return <canvas ref={canvas} className="sheet" role="img" aria-label={`Page ${n}`} style={{ aspectRatio: ratio }} />;
}

function Pages({ file, content, onDetails, onBroken }: BodyProps) {
  const [open, setOpen] = useState<{ pdf: Pdf; shape: number } | "failed">();
  useEffect(() => {
    let live = true;
    let task: ReturnType<PdfJs["getDocument"]> | undefined;
    async function start() {
      const js = await load();
      if (!live) return;
      // Only the parts of the file that the pages in view need.
      task = js.getDocument({ url: content.url, useSystemFonts: true, disableAutoFetch: true, disableStream: true });
      const pdf = await task.promise;
      const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
      if (!live) return;
      setOpen({ pdf, shape: first.width / first.height });
      onDetails(`${pdf.numPages} ${pdf.numPages === 1 ? "page" : "pages"}`);
    }
    start().catch(() => { if (live) { setOpen("failed"); onBroken(); } });
    return () => { live = false; void task?.destroy(); };
  }, [content.url, onDetails, onBroken]);
  if (open === "failed") return <State icon={FileWarning} title="This PDF cannot be shown" detail={file.path} />;
  if (!open) return null;
  return <div className="sheets">{Array.from({ length: open.pdf.numPages }, (_, i) => <Sheet key={i} pdf={open.pdf} n={i + 1} shape={open.shape} />)}</div>;
}

export const pdf: Kind = { id: "pdf", read: "address", shows: (file) => file.media === "pdf", Body: Pages };
