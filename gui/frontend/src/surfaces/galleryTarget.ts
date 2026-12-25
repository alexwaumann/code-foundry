/**
 * The Gallery surface's images: the daemon's JSON (file.open --images, artifact.open) kept as it
 * came, since a tab's params are strings. Which tab a set has is shell/identity.ts's. Pure.
 */
import { fileName } from "@/lib/filePath";
import { plainLine } from "@/lib/plainText";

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
