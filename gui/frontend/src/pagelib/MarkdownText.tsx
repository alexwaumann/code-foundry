import { copyText } from "./copyText";
import type { BodyProps } from "./MarkdownBody";
import { markdownBody } from "./parts";

const { Body } = markdownBody;

/**
 * Markdown without a page around it, for the app's own use too (a plugin's question in ConfirmDialog): nothing here may
 * import the page's client, which throws where there is none. `Markdown` gives it the `folder`.
 */
export function MarkdownText(props: BodyProps) {
  return <Body {...props} copy={copyText} fallback={<span role="status" data-cf-loading>Loading Markdown…</span>} />;
}
