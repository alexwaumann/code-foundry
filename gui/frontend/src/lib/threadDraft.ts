export interface EmberFocusTarget {
  threadId: string;
  /** The item id of the message that started the request. */
  id: string;
  title: string;
}

const THREAD = "thread:";
const FOCUS = ":focus:";

/**
 * The compose store key of a thread's follow-up draft. Apart from stores/threadActions.ts
 * (which re-exports it) so light modules (stores/fileFinder.ts, which keys/bindings.ts
 * imports) need not pull the compose store in.
 */
export function threadDraftKey(threadId: string, emberFocus?: EmberFocusTarget): string {
  if (emberFocus?.threadId === threadId) return emberFocusDraftKey(threadId, emberFocus.id);
  return THREAD + threadId;
}

/** A request's own draft, kept with thread drafts across reloads. */
export function emberFocusDraftKey(threadId: string, requestId: string): string {
  return `${THREAD}${threadId}${FOCUS}${encodeURIComponent(requestId)}`;
}

/** The thread whose removal drops this draft. Daemon thread ids have no colon. */
export function draftThreadId(key: string): string | null {
  if (!key.startsWith(THREAD)) return null;
  const end = key.lastIndexOf(FOCUS);
  return key.slice(THREAD.length, end < 0 ? undefined : end);
}

/** Focus is sticky in the pane but sent with each message. The composer copy
 * distinguishes the envelope from a user typing the same lines literally. */
export function focusedRequest(message: { text: string; composerText: string }): string | undefined {
  if (!message.composerText) return undefined;
  // The daemon trims trailing whitespace, including an attachment-only newline.
  const envelope = /^Continue request \[([^\]\r\n]+)\]\n\[Focus\](?:\n|$)/.exec(message.text);
  if (!envelope || message.composerText.startsWith(envelope[0])) return undefined;
  return envelope[1];
}

/** An unsent message belongs to the draft it came from, even after Back. */
export function sentDraftKey(threadId: string, message: { text: string; composerText: string }): string {
  const request = focusedRequest(message);
  return request ? emberFocusDraftKey(threadId, request) : threadDraftKey(threadId);
}
