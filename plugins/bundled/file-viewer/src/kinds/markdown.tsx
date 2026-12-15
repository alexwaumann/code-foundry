import { useCallback, useRef } from "react";
import { Markdown, view } from "@cf/view";
import { useAddress } from "../useFile.js";
import { anchor, decoded, folder, linkLines, localPath } from "../paths.js";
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

function toHeading(document: HTMLElement | null, name: string) {
  const headings = [...document?.querySelectorAll("h1, h2, h3, h4, h5, h6") ?? []];
  headings.find((heading) => anchor(heading.textContent ?? "") === decoded(name).toLowerCase())?.scrollIntoView();
}

function Document({ file, content, act }: BodyProps) {
  const document = useRef<HTMLElement>(null);
  const base = folder(file.path);
  const image = useCallback((src: string, alt: string) => <Picture key={src} src={src} alt={alt} base={base} />, [base]);
  const toWeb = useCallback((url: string) => void act(view.invoke("url.open", { url })), [act]);
  // Undefined leaves an address on the web to onLink. One of another kind, such as mailto:, is plain text.
  const link = useCallback((href: string) => {
    if (href.startsWith("#")) return () => toHeading(document.current, href.slice(1));
    const path = localPath(href);
    return path === null ? undefined : () => void act(view.invoke("file.open", { path, base, ...linkLines(href) }));
  }, [act, base]);
  return <article ref={document} className="cf-markdown document">
    <Markdown text={content.text} resolveImage={asWritten} image={image} resolveLink={link} onLink={toWeb} />
  </article>;
}

export const markdown: Kind = { id: "markdown", look: "Rendered", read: "text", shows: endsIn("md", "markdown", "mdx"), keepsLook: true, Body: Document };
