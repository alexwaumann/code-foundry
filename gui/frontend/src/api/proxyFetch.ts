/**
 * The HTTP request a page asks for with the bridge's cf.fetch or the page SDK's fetch
 * (docs/notes/bridge-fetch.md), made by the daemon so the API's CORS rules do not apply. A
 * page's own read of someone else's service, not a user action: no command.
 */

export interface ProxyFetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  /** The body as text, sent as UTF-8. */
  body: string;
  timeoutMs: number;
}

export interface ProxyFetchAnswer {
  status: number;
  statusText: string;
  /** Lower-case name → value. */
  headers: Record<string, string>;
  /** The body, read as UTF-8. */
  body: string;
  /** The URL that answered, after redirects. */
  url: string;
}

/** How long past the request's own timeout the call waits for the daemon to say so. */
export const ANSWER_GRACE_MS = 3000;
