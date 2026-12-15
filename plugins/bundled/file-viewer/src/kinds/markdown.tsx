import { useCallback } from "react";
import { Markdown } from "@cf/view";
import { useAddress } from "../useFile.js";
import { folder, localPath } from "../paths.js";
import { endsIn, type BodyProps, type Kind } from "./kind.js";

/** A picture beside the document. One on the web is its own address. */
function Picture({ src, alt, base }: { src: string; alt: string; base: string }) {
  const path = localPath(src);
  const { url } = useAddress(path, { base });
  const address = path === null ? src : url;
  return address ? <img src={address} alt={alt} /> : <span className="missing-image text-caption">{alt || src}</span>;
}

/** Lets every address through to Picture. `image` alone hears only of those on the web. */
const asWritten = (src: string) => src;

function Document({ file, content }: BodyProps) {
  const base = folder(file.path);
  const image = useCallback((src: string, alt: string) => <Picture key={src} src={src} alt={alt} base={base} />, [base]);
  return <article className="cf-markdown document"><Markdown text={content.text} resolveImage={asWritten} image={image} /></article>;
}

export const markdown: Kind = { id: "markdown", look: "Rendered", read: "text", shows: endsIn("md", "markdown", "mdx"), keepsLook: true, Body: Document };
