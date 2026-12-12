import { createContext, memo, useContext } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { rehypeTaskItems, remarkTaskItems, taskItemOf } from "@/lib/taskItems";
import type { MarkdownProps } from "./Markdown";

const Actions = createContext<Omit<MarkdownProps, "text">>({});

/** Keep raw HTML and remote images out of the document. A Markdown link
 * never navigates the plugin WebKit view, even on a modified click. */
const components: Components = {
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
  a: function Link({ href, children }) {
    const { onLink } = useContext(Actions);
    return href && /^https?:\/\//i.test(href) && onLink
      ? <button type="button" className="text-link" onClick={() => { onLink(href); }}>{children}</button>
      : <span>{children}</span>;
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
const Content = memo(function Content({ text }: { text: string }) {
  return <ReactMarkdown skipHtml remarkPlugins={[remarkGfm, remarkTaskItems]} rehypePlugins={[rehypeTaskItems]} components={components}>{text}</ReactMarkdown>;
});

export default function MarkdownBody(props: MarkdownProps) {
  return <Actions.Provider value={props}><Content text={props.text} /></Actions.Provider>;
}
