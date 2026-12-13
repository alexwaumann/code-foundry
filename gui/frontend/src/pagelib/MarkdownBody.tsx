import { createContext, memo, useContext } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { rehypePluginsFor } from "@/lib/markdownPlugins";
import { rehypeTaskItems, remarkTaskItems, taskItemOf } from "@/lib/taskItems";
import type { MarkdownProps } from "./Markdown";

const Actions = createContext<Omit<MarkdownProps, "text">>({});

/** Keep raw HTML and remote images out of the document. A Markdown link
 * never navigates the plugin WebKit view, even on a modified click. */
const components: Components = {
  img: function Image({ src, alt }) {
    const { image } = useContext(Actions);
    if (image && typeof src === "string" && src.startsWith("https://")) return image(src, alt ?? "");
    return alt ? <span>{alt}</span> : null;
  },
  a: function Link({ href, children }) {
    const { onLink, linkBase, onExternalLink } = useContext(Actions);
    if (!href || !onLink || href.startsWith("#")) return <span>{children}</span>;
    let url = href;
    if (!/^https?:\/\//i.test(url)) {
      if (!linkBase) return <span>{children}</span>;
      try { url = new URL(url, linkBase).href; } catch { return <span>{children}</span>; }
      if (!/^https?:\/\//i.test(url)) return <span>{children}</span>;
    }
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
  return <Actions.Provider value={props}><Content text={props.text} html={!!props.image} /></Actions.Provider>;
}
