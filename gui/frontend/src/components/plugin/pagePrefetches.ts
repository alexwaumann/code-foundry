import { pageFailure } from "@/api/pageFailure";
import { pageOperations } from "@/api/pageOperations";
import type { PageHandle } from "@/components/files/NativePage";
import { afterDwell, startPrefetch } from "@/stores/prefetch";

/** How many of a page's prefetches may wait out their dwell together. More are dropped. */
const MAX_DWELLING = 16;

/**
 * What one page asks for ahead of need (cfView.prefetch). It holds only the dwells: a read that
 * has started is the daemon's, which keeps the answer for the next call of the same. So none of
 * it is among the page's own calls, and the page hears nothing but that it asked wrongly.
 */
export class PagePrefetches {
  private readonly dwelling = new Map<number, () => void>();
  /** Which time in view this is. */
  private turn = 0;

  /** Takes msg if it is about a prefetch. `read` asks the daemon, and is null while the page may not prefetch. */
  receive(msg: Record<string, unknown>, port: Pick<PageHandle, "post">, read: ((command: string, argsJson: string) => Promise<unknown>) | null): boolean {
    const { type, id, command, args } = msg;
    if (type !== "cf:view:prefetch" && type !== "cf:view:endPrefetch") return false;
    if (typeof id !== "number") return true;
    this.end(id);
    if (type === "cf:view:endPrefetch" || !read || this.dwelling.size >= MAX_DWELLING) return true;
    const refuse = (error: string) => { port.post({ type: "cf:view:prefetchRefused", error }, "*"); };
    if (typeof command !== "string" || !pageOperations.get(command)?.prefetch) {
      refuse(String(command) + " cannot be prefetched");
      return true;
    }
    const argsJson = JSON.stringify(args);
    const { turn } = this;
    this.dwelling.set(id, afterDwell(() => {
      this.dwelling.delete(id);
      startPrefetch(command, argsJson, () => read(command, argsJson).catch((err: unknown) => {
        // The daemon also ends the read of a page that closes, as after the click this was for.
        if (turn !== this.turn) return;
        // These say something of this one, and nothing of the next.
        const { code, error } = pageFailure(err);
        if (code === "invalid") refuse(error);
        else if (code !== "not-found") throw err;
      }));
    }));
    return true;
  }

  private end(id: number) {
    this.dwelling.get(id)?.();
    this.dwelling.delete(id);
  }

  /** The page is out of view or gone, or has another target. */
  stop() {
    this.turn++;
    for (const end of this.dwelling.values()) end();
    this.dwelling.clear();
  }
}
