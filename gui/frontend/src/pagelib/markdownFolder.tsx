/** The images of a document that has a `base`. Apart from the parser, which loads on its own and has no page to ask. */
import type { CSSProperties } from "react";
import { localPath } from "./markdownLinks";
import { useAddress } from "./useFile";

export interface ImageSize { width?: string | number | undefined; height?: string | number | undefined }

/** Narrower than it was given where there is no room, and then not squashed. */
function styleOf({ width, height }: ImageSize): CSSProperties {
  return { maxWidth: "100%", ...(width !== undefined && height !== undefined && { height: "auto", aspectRatio: `${String(width)} / ${String(height)}` }) };
}

function LocalImage({ path, base, src, alt, ...size }: ImageSize & { path: string; base: string; src: string; alt: string }) {
  const { data, error, onError } = useAddress({ path, base }, false);
  if (data) return <img src={data.url} alt={alt} {...size} style={styleOf(size)} onError={onError} />;
  // Marked as still to come: what is below moves once it has its height.
  return error === undefined ? <span hidden data-cf-loading /> : <span className="text-caption" data-missing-image>{alt || src}</span>;
}

/** An image beside the document, or one on the web, which loads from there as in the app. */
export function FolderImage({ src, base, alt, ...size }: ImageSize & { src: string; base: string; alt: string }) {
  if (/^https:\/\//i.test(src)) return <img src={src} alt={alt} {...size} style={styleOf(size)} loading="lazy" referrerPolicy="no-referrer" />;
  const path = localPath(src);
  return path === null ? (alt ? <span>{alt}</span> : null) : <LocalImage key={path} path={path} base={base} src={src} alt={alt} {...size} />;
}
