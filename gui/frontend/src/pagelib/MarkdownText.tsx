import { lazy, Suspense } from "react";
import { copyText } from "./copyText";
import type { BodyProps } from "./MarkdownBody";

const Body = lazy(() => import("./MarkdownBody"));

/**
 * Markdown without a page around it, for the app's own use too (WindowPrompt): nothing here may
 * import the page's client, which throws where there is none. `Markdown` gives it the `folder`.
 */
export function MarkdownText(props: BodyProps) {
  return <Suspense fallback={<span role="status" data-cf-loading>Loading Markdown…</span>}><Body {...props} copy={copyText} /></Suspense>;
}
