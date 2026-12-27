import type { CompareFileView, CompareView } from "@/api/compare";
import type { ThreadView } from "@/api/threads";
import { EMPTY_TREE } from "@/surfaces/diffTarget";

/** Only folders recorded on this worker. In particular, never substitute the
 * project's main checkout when a worktree is missing. */
export function reviewCheckouts(worker: Pick<ThreadView, "projectId" | "worktreePath" | "checkoutPaths">) {
  const primary = worker.projectId && worker.worktreePath ? [{ projectId: worker.projectId, path: worker.worktreePath }] : [];
  return [...primary, ...worker.checkoutPaths.filter((c) => c.path && c.projectId !== primary[0]?.projectId)];
}

/** The daemon falls back to HEAD (or the empty tree) without a merge base. */
export function reviewBase({ base }: CompareView): string {
  if (base.sha === EMPTY_TREE) return "Empty tree";
  const label = base.label === "HEAD" ? "HEAD" : `Merge base with ${base.label}`;
  return `${label} · ${base.sha.slice(0, 8)}`;
}

export function imageType(path: string): string | undefined {
  const ext = /\.(png|jpe?g|gif|webp|avif)$/i.exec(path)?.[1]?.toLowerCase();
  return ext ? `image/${ext === "jpg" ? "jpeg" : ext}` : undefined;
}

export function isReviewImage(file: CompareFileView): boolean {
  return !file.submodule && !!imageType(file.path);
}

/** Choose the same capture in the chat and when opening the saved preview. */
export function savedImage<T extends CompareFileView>(files: readonly T[]): T | undefined {
  return files.find((file) => isReviewImage(file) && file.status !== "D" && !/before\.[^.]+$/.test(file.path));
}

/** A worker may add two captures in one change. Pair only explicit sibling
 * names, both additions. A modified file always compares its own git sides. */
export function screenshotPair<T extends CompareFileView>(file: T, files: readonly T[]): [T, T] | null {
  const added = (f: T) => f.status === "A" || f.status === "?";
  if (!added(file) || !isReviewImage(file)) return null;
  const match = /(^|[./_-])(before|after)(\.[^./]+)$/.exec(file.path);
  if (!match) return null;
  const before = match[2] === "before";
  const sibling = file.path.slice(0, match.index + (match[1]?.length ?? 0)) + (before ? "after" : "before") + (match[3] ?? "");
  const other = files.find((f) => f.path === sibling && added(f) && isReviewImage(f));
  return other ? before ? [file, other] : [other, file] : null;
}
