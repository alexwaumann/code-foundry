import { createContext, memo, useContext } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { rehypePluginsFor } from "@/lib/markdownPlugins";
import { rehypeTaskItems, remarkTaskItems, taskItemOf } from "@/lib/taskItems";
import type { MarkdownProps } from "./Markdown";

const Actions = createContext<Omit<MarkdownProps, "text">>({});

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

/** Keep raw HTML and remote images out of the document. A Markdown link
 * never navigates the plugin WebKit view, even on a modified click. */
const components: Components = {
  img: function Image({ src, alt = "", width, height }) {
    const { image, resolveImage } = useContext(Actions);
    const to = typeof src === "string" && src ? resolveImage?.(src, alt) : undefined;
    if (to) return image ? image(to, alt) : <img src={to} alt={alt} width={width} height={height} style={{ maxWidth: "100%" }} />;
    if (to === undefined && image && typeof src === "string" && src.startsWith("https://")) return image(src, alt);
    return alt ? <span>{alt}</span> : null;
  },
  a: function Link({ href, children }) {
    const { onLink, linkBase, onExternalLink, resolveLink } = useContext(Actions);
    const to = href ? resolveLink?.(href) : undefined;
    if (typeof to === "function") return <button type="button" className="text-link" aria-description={href} onClick={() => { to(); }}>{children}</button>;
    const url = to === undefined ? absolute(href, linkBase) : to;
    if (!url || !onLink) return <span>{children}</span>;
    return <button type="button" className="text-link" aria-description={url} onClick={e => {
      const open = (e.metaKey || e.ctrlKey) && onExternalLink ? onExternalLink : onLink;
      open(url);
    }}>{children}</button>;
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
const Content = memo(function Content({ text, html }: { text: string; html: boolean }) {
  return <ReactMarkdown skipHtml={!html} remarkPlugins={[remarkGfm, remarkTaskItems]} rehypePlugins={html ? github : [rehypeTaskItems]} components={components}>{text}</ReactMarkdown>;
});

export default function MarkdownBody(props: MarkdownProps) {
  return <Actions.Provider value={props}><Content text={props.text} html={!!(props.image ?? props.resolveImage)} /></Actions.Provider>;
}
