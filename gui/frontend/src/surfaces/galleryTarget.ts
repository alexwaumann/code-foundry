/**
 * The Gallery surface's images: the daemon's JSON (file.open --images, artifact.open) kept as it
 * came, since a tab's params are strings. Which tab a set has is shell/identity.ts's. Pure.
 */
import { fileName, resolvePath } from "@/lib/filePath";
import { plainLine } from "@/lib/plainText";
import type { GalleryLocation } from "@/pagelib/view";

export const GALLERY_KIND = "gallery";

/** One image of a gallery. */
export interface GalleryImage {
  /** Absolute when the daemon could read it; otherwise as the thread gave it. */
  path: string;
  /** Model text, cleaned; "" for none. */
  caption: string;
  /** The file's modification time the daemon saw; 0 for an image that will not show. */
  stamp: number;
}

/** A tab's images param, as a list; what is not an image is left out, and bad JSON is none. */
export function parseGalleryImages(raw: string): readonly GalleryImage[] {
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.flatMap((v: unknown): GalleryImage[] => {
    if (typeof v !== "object" || v === null) return [];
    const { path, caption, stamp } = v as { path?: unknown; caption?: unknown; stamp?: unknown };
    if (typeof path !== "string" || !path) return [];
    return [{ path, caption: typeof caption === "string" ? plainLine(caption) : "", stamp: typeof stamp === "number" ? stamp : 0 }];
  });
}

/** Which version of which file an image is: an image rewritten at its path is another one. */
export function imageKey(image: GalleryImage): string {
  return `${String(image.stamp)}:${image.path}`;
}

/** The file's name, the end of the path when it has none. */
export function imageName(image: GalleryImage): string {
  return fileName(image.path) || image.path;
}

/** What names an image to the user: its caption, else its file's name. */
export function imageLabel(image: GalleryImage): string {
  return image.caption || imageName(image);
}

/** Where each image of a Gallery tab is, as the daemon tells a page (gallery_target.go
 * galleryPath): its absolute path, or one read against the checkout `base`. One with ~ or with no
 * checkout names no file that both agree on, and is left out. */
export function galleryPaths(base: string, images: readonly GalleryImage[]): string[] {
  return images.flatMap((image) => {
    const path = resolvePath(base, image.path);
    return path.startsWith("/") ? [path] : [];
  });
}

/** The image a Gallery tab has open, as its page is told: only one of the tab's images, so that a
 * page cannot keep a path there that the tab does not have. Null for the grid. */
export function galleryLocation(open: string | undefined, paths: readonly string[]): GalleryLocation | null {
  return open && paths.includes(open) ? { path: open } : null;
}
