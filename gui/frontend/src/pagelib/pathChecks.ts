/** Which of a document's paths the file viewer shows: where to look for each, and the answers, asked in batches. */
import { normalizePath } from "@/lib/filePath";
import { client } from "./client";

/** file.viewable's most paths at once. */
const BATCH = 64;

/** Where a relative path may be: beside the document, then from its checkout. Absolute and `~/` ones as written. */
export function candidates(path: string, base: string, checkout: string | undefined): string[] {
  if (path.startsWith("/") || path === "~" || path.startsWith("~/")) return [path];
  const from = (dir: string) => {
    if (dir.startsWith("/")) return normalizePath(`${dir}/${path}`);
    if (dir !== "~" && !dir.startsWith("~/")) return null;
    // Kept relative, so that a `..` past the top of the home folder stays to be seen.
    const joined = normalizePath(`${dir.slice(2)}/${path}`);
    return joined === ".." || joined.startsWith("../") ? null : joined === "." ? "~" : `~/${joined}`;
  };
  const out = [from(base), checkout ? from(checkout) : null].filter((p): p is string => p !== null);
  return [...new Set(out)];
}

type Answer = "viewable" | "no";

/** The answers for one document's paths, asked in batches. */
export class PathChecks {
  private readonly answers = new Map<string, Answer>();
  private readonly asked = new Set<string>();
  private queued: string[] = [];
  private readonly listeners = new Set<() => void>();

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  answer(path: string): Answer | undefined {
    return this.answers.get(path);
  }

  /** Asks for paths not asked yet, with the others that come on screen in this task. */
  want(paths: readonly string[]): void {
    const fresh = paths.filter((p) => !this.asked.has(p));
    if (fresh.length === 0) return;
    for (const p of fresh) this.asked.add(p);
    if (this.queued.length === 0) setTimeout(() => { this.flush(); }, 0);
    this.queued.push(...fresh);
  }

  private flush(): void {
    const all = this.queued;
    this.queued = [];
    for (let i = 0; i < all.length; i += BATCH) void this.ask(all.slice(i, i + BATCH));
  }

  private async ask(paths: string[]): Promise<void> {
    const result = await client.read("file.viewable", { paths });
    if (!result.ok) {
      // Left as code. A span drawn after this asks again.
      for (const p of paths) this.asked.delete(p);
      return;
    }
    for (const item of result.data.items) this.answers.set(item.path, item.viewable ? "viewable" : "no");
    for (const fn of this.listeners) fn();
  }
}
