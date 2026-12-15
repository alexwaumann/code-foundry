/** The app's highlighter for diffs (pagelib/code/diffPool.ts), made for the first one shown. */
import { DiffPool } from "@/pagelib/code/diffPool";

let pool: DiffPool | undefined;

export function diffPool(): DiffPool {
  return (pool ??= new DiffPool());
}
