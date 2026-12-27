import { quoteAt, type CitationBody } from "@/lib/citation";

/** The longest quote a Reply puts in the message: the message's own words up to here, cut at a word. */
export const REPLY_QUOTE_MAX = 400;

/**
 * A Reply to a whole message as a quote (the same chip a selection makes): its plain text
 * from the start, at most REPLY_QUOTE_MAX characters cut at a space, with the item it came
 * from so Ember knows which message was meant. Null for a message with no words.
 */
export function messageQuote(threadId: string, itemId: string, plain: string): CitationBody | null {
  let end = plain.length;
  if (end > REPLY_QUOTE_MAX) {
    const space = plain.lastIndexOf(" ", REPLY_QUOTE_MAX);
    end = space >= REPLY_QUOTE_MAX / 2 ? space : REPLY_QUOTE_MAX;
  }
  const q = quoteAt(plain, 0, end);
  return q && { threadId, itemId, comment: "", ...q };
}

/**
 * A Reply to a result card (a task) or a request: its title and id, from the reply it sits
 * under. The id is in the quote's words, where Ember reads it, and a quoted task or request
 * also joins the message to its request (quotedRequest); the title leads, so the chip reads
 * as the title.
 */
export function workQuote(threadId: string, itemId: string, work: { kind: "task" | "request"; id: string; title: string }): CitationBody {
  return { threadId, itemId, text: `${work.title.trim() || work.id} (${work.kind} ${work.id})`, comment: "", start: 0, end: 0, prefix: "", suffix: "" };
}

const WORK = /\((task|request) ([^\s()]+)\)$/;

/**
 * The request a message continues: the first quoted task or request (workQuote) of Ember's
 * own that belongs to one. Removing the quote removes it; nothing else sets it. A task
 * belongs to the request linking it or its parent.
 */
export function quotedRequest(
  threadId: string,
  cites: readonly Pick<CitationBody, "threadId" | "text">[],
  requests: readonly { id: string; taskIds: readonly string[] }[],
  parents: ReadonlyMap<string, string>,
): string | null {
  for (const c of cites) {
    if (c.threadId !== threadId) continue;
    const m = WORK.exec(c.text);
    if (!m) continue;
    const [, kind, id = ""] = m;
    if (kind === "request" && requests.some((r) => r.id === id)) return id;
    if (kind !== "task") continue;
    const root = parents.get(id) || id;
    const r = requests.find((x) => x.taskIds.includes(id) || x.taskIds.includes(root));
    if (r) return r.id;
  }
  return null;
}
