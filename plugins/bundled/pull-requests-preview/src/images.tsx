import { useEffect, useRef, useState } from "react";
import { view } from "@cf/view";

// Keep slots free for actions and other reads. A long virtualized
// discussion often has dozens of comments from the same few authors.
const pending = new Map<string, Promise<string>>();
const cached = new Map<string, string>();
const queue: (() => void)[] = [];
let active = 0;
let bytes = 0;
async function load(url: string, repo: string, number: number) {
  if (active >= 3) await new Promise<void>(resume => queue.push(resume));
  active++;
  try {
    const result = await view.read("pr.image", { repo, number, url });
    if (!result.ok || result.asked || result.exitCode) return "";
    const src = "data:" + result.data.mime + ";base64," + result.data.contents;
    while (cached.size && bytes + src.length > 4 * 1024 * 1024) {
      const key = cached.keys().next().value!;
      bytes -= cached.get(key)!.length;
      cached.delete(key);
    }
    cached.set(url, src);
    bytes += src.length;
    return src;
  } finally {
    active--;
    queue.shift()?.();
  }
}

function Picture({ url, alt, avatar }: { url: string; alt: string; avatar?: boolean }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState(cached.get(url));
  const [failed, fail] = useState(false);
  useEffect(() => {
    const state = view.getSnapshot();
    const { repo, number } = state?.model ?? {};
    if (!url || !repo || !number || !state?.reads.includes("pr.image") || src !== undefined) return;
    let alive = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      observer.disconnect();
      const request = pending.get(url) ?? load(url, repo, number).catch(() => "").finally(() => pending.delete(url));
      pending.set(url, request);
      void request.then(value => { if (alive) setSrc(value); });
    }, { rootMargin: "200px" });
    observer.observe(anchor.current!);
    return () => { alive = false; observer.disconnect(); };
  }, [url, src]);
  return <span ref={anchor} className={avatar ? "avatar" : "attachment"} aria-hidden={avatar}>
    {src && !failed ? <img src={src} alt={avatar ? "" : alt} decoding="async" onError={() => fail(true)} /> :
      avatar ? alt.charAt(0).toUpperCase() || "?" : alt || "Image unavailable"}
  </span>;
}

export function Avatar({ login, url = "" }: { login: string; url?: string }) {
  return <Picture key={url} avatar url={url} alt={login} />;
}

export function attachment(url: string, alt: string) {
  return <Picture key={url} url={url} alt={alt} />;
}
