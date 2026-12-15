import { useCallback, useEffect, useRef, useState } from "react";
import { view } from "@cf/view";
import { MIB, readEnd, readStart, type ReadPart, type ReadText } from "./reading.js";

const read: ReadPart = (args, signal) => view.read("file.read", args, signal);

/** A file opens with this much of it, and each request for more adds as much. */
const STEP = 4 * MIB;

interface Result { of: string; text: ReadText | null; error: string }

/**
 * The text of a file, read again whenever `version` changes. The last text stays until the next
 * is there. `from` is "start" or "end" of the file, or null to read nothing. `line` has to be in it.
 */
export function useText(path: string, version: string, from: "start" | "end" | null, line = 0) {
  const [limit, setLimit] = useState(STEP);
  const [result, setResult] = useState<Result | null>(null);
  const last = useRef<Result | null>(null);
  useEffect(() => {
    if (!from) return;
    const reading = new AbortController();
    const { signal } = reading;
    const before = last.current?.of === from ? last.current.text : null;
    const keep = (next: Result) => { if (!signal.aborted) setResult(last.current = next); };
    (from === "end" ? readEnd(read, path, MIB, before, signal) : readStart(read, path, limit, line, signal)).then(
      (text) => keep({ of: from, text, error: "" }),
      (e: unknown) => keep({ of: from, text: before, error: e instanceof Error ? e.message : String(e) }));
    return () => reading.abort();
  }, [path, version, from, limit, line]);
  const now = result?.of === from ? result : null;
  return { text: now?.text ?? null, error: now?.error ?? "", more: useCallback(() => setLimit((n) => n + STEP), []) };
}

/** An address for `src`, or none for a null path. Another version gets another one. */
export function useAddress(path: string | null, { base, version = "" }: { base?: string; version?: string } = {}) {
  const [result, setResult] = useState({ url: "", error: "" });
  // Code Foundry may have restarted, and the address with it. One more try is enough to know.
  const [retried, setRetried] = useState("");
  useEffect(() => {
    if (path === null) return;
    const reading = new AbortController();
    void view.read("file.url", { path, ...(base && { base }) }, reading.signal).then((file) => {
      if (reading.signal.aborted) return;
      setResult((last) => file.ok && !file.asked ? { url: file.data.url, error: "" } : { ...last, error: file.ok ? file.message : file.error });
    });
    return () => reading.abort();
  }, [path, base, version, retried]);
  return { ...result, retry: useCallback(() => setRetried(version), [version]) };
}
