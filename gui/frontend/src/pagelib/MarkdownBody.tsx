import { createContext, memo, useContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { isMermaidFence } from "@/components/mermaid/diagramInfo";
import { matchPath } from "@/lib/pathChips";
import { rehypePluginsFor } from "@/lib/markdownPlugins";
import { fitScrollbar } from "@/lib/scrollbarFit";
import { rehypeTaskItems, remarkTaskItems, taskItemOf } from "@/lib/taskItems";
import { rehypeHeadingIds, showAnchor } from "./headingIds";
import type { MarkdownProps } from "./Markdown";
import { Fence, type CopyText } from "./MarkdownFence";
import { MermaidFence } from "./Mermaid";

export interface BodyProps extends MarkdownProps {
  copy?: CopyText;
  /** What `base` needs of the page. */
  folder?: Pick<typeof import("./markdownLinks"), "localPath" | "openLink"> & { Image: typeof import("./markdownFolder").FolderImage } & Pick<typeof import("./markdownPaths"), "PathCode" | "PathsOf">;
}
/** `document`: inside `cf-markdown`, where the parts of a text are the app's and not bare elements. */
const Actions = createContext<Omit<BodyProps, "text"> & { document?: boolean }>({});

/** The HTTP(S) address of a link no resolver took, null when it has none. */
function absolute(href: string | undefined, base: string | undefined): string | null {
  if (!href || href.startsWith("#")) return null;
  if (/^https?:\/\//i.test(href)) return href;
  try {
    const url = base && new URL(href, base).href;
    return url && /^https?:\/\//i.test(url) ? url : null;
  } catch {
    return null;
  }
}

type Press = Pick<MouseEvent | KeyboardEvent, "metaKey" | "ctrlKey" | "currentTarget">;

/** A button; in a document an element that breaks across lines as the text around it does, which a button cannot. */
function LinkTo({ to, onPress, children }: { to: string | undefined; onPress: (e: Press) => void; children: ReactNode }) {
  const { document } = useContext(Actions);
  if (!document) return <button type="button" className="text-link" aria-description={to} onClick={onPress}>{children}</button>;
  // No href: nothing here may navigate the page's view, whichever way it is pressed.
  return <a role="link" tabIndex={0} aria-description={to} onClick={onPress} onKeyDown={(e) => { if (e.key === "Enter") onPress(e); }}>{children}</a>;
}

/** Keep raw HTML and remote images out of the document. A Markdown link
 * never navigates the plugin WebKit view, even on a modified click. */
const components: Components = {
  img: function Image({ src, alt = "", width, height }) {
    const { image, resolveImage, base, folder } = useContext(Actions);
    const to = typeof src === "string" && src ? resolveImage?.(src, alt) : undefined;
    if (to) return image ? image(to, alt) : <img src={to} alt={alt} width={width} height={height} style={{ maxWidth: "100%" }} />;
    if (to === undefined && image && typeof src === "string" && src.startsWith("https://")) return image(src, alt);
    if (to === undefined && base !== undefined && folder && typeof src === "string" && src) return <folder.Image src={src} base={base} alt={alt} width={width} height={height} />;
    return alt ? <span>{alt}</span> : null;
  },
  a: function Link({ href, children }) {
    const { onLink, linkBase, onExternalLink, resolveLink, base, folder, onLinkError } = useContext(Actions);
    const to = href ? resolveLink?.(href) : undefined;
    if (typeof to === "function") return <LinkTo to={href} onPress={() => { to(); }}>{children}</LinkTo>;
    const url = to === undefined ? absolute(href, linkBase) : to;
    if (base !== undefined && folder && href && to !== null) {
      if (to === undefined && href.startsWith("#")) return <LinkTo to={href} onPress={(e) => { showAnchor(e.currentTarget, href); onLinkError?.(""); }}>{children}</LinkTo>;
      // `linkBase` has made a web address of a relative one.
      const at = url ?? (folder.localPath(href) === null ? null : href);
      if (at && !(url && onLink)) return <LinkTo to={at} onPress={() => { folder.openLink(at, base, onLinkError); }}>{children}</LinkTo>;
    }
    if (!url || !onLink) return <span>{children}</span>;
    return <LinkTo to={url} onPress={(e) => {
      const open = (e.metaKey || e.ctrlKey) && onExternalLink ? onExternalLink : onLink;
      open(url);
    }}>{children}</LinkTo>;
  },
  code: function InlineCode({ node: _node, className, children, ...props }) {
    const { base, checkout, folder, onLinkError } = useContext(Actions);
    // A code block's text ends in a newline, and a fence with a language has its class.
    const match = base !== undefined && folder && typeof children === "string" && !className && !children.includes("\n") ? matchPath(children.trim(), "code") : null;
    if (match && base !== undefined && folder) return <folder.PathCode match={match} base={base} checkout={checkout} onError={onLinkError} />;
    return <code className={className} {...props}>{children}</code>;
  },
  pre: function Pre({ node, ...props }) {
    const { document, copy } = useContext(Actions);
    const el = node?.children.find((c) => c.type === "element" && c.tagName === "code");
    if (!document || !copy || el?.type !== "element") return <pre {...props} />;
    const classes = Array.isArray(el.properties.className) ? el.properties.className.map(String) : [];
    const lang = classes.find((c) => c.startsWith("language-"))?.slice("language-".length) ?? "";
    const code = el.children.map((c) => (c.type === "text" ? c.value : "")).join("");
    const text = code.replace(/\n$/, "");
    const fence = <Fence lang={lang} code={text} copy={copy} />;
    // A ```mermaid fence is the diagram, as GitHub and the app's File tab draw it.
    return isMermaidFence(lang) ? <MermaidFence code={text} block={fence} /> : fence;
  },
  table: function Table({ node: _node, ...props }) {
    const { document } = useContext(Actions);
    return document ? <div ref={fitScrollbar} className="cf-table"><table>{props.children}</table></div> : <table {...props} />;
  },
  input: function Task({ node, checked }) {
    const { onTask, taskOverrides } = useContext(Actions);
    const task = taskItemOf(node);
    return (
      <input type="checkbox" checked={(task && taskOverrides?.get(task.index)) ?? !!checked} disabled={!task || !onTask}
        aria-label={task?.text || "Task"} onChange={(e) => { if (task) onTask?.(task, e.target.checked); }} />
    );
  },
};

// A pending task, a clock tick or a new callback should neither reparse
// an entire description nor replace a focused checkbox.
const github = rehypePluginsFor({ html: true, pathChips: false, tasks: true });
const inFolder = [...github, rehypeHeadingIds];
const Content = memo(function Content({ text, html, anchors }: { text: string; html: boolean; anchors: boolean }) {
  return <ReactMarkdown skipHtml={!html} remarkPlugins={[remarkGfm, remarkTaskItems]} rehypePlugins={anchors ? inFolder : html ? github : [rehypeTaskItems]} components={components}>{text}</ReactMarkdown>;
});

export default function MarkdownBody(props: BodyProps) {
  // Whether the page put it in a `cf-markdown`, asked before anything of it is drawn or parsed.
  const [document, setDocument] = useState<boolean | null>(null);
  const place = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => { setDocument(!!place.current?.closest(".cf-markdown")); }, []);
  if (document === null) return <span ref={place} hidden />;
  const content = <Content text={props.text} html={props.base !== undefined || !!(props.image ?? props.resolveImage)} anchors={props.base !== undefined} />;
  const Paths = props.base !== undefined ? props.folder?.PathsOf : undefined;
  return <Actions.Provider value={{ ...props, document }}>{Paths ? <Paths>{content}</Paths> : content}</Actions.Provider>;
}
