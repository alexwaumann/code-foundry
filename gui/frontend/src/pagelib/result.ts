import type { PageErrorCode } from "./operations";

/**
 * Why a call came to nothing. `code` is for the page to decide by, and the same for every call:
 * "declined" when the user said no, "cancelled" when the page ended the call itself or what it
 * asked the user about went meanwhile, "timeout" when there was no answer in time. `error` is a sentence for people, and may change.
 *
 * A watch or a read that fails has the last value as `data` too, for as long as nothing says that
 * it is wrong, as while the user is offline: show both. Without it there is nothing to show, also
 * not what an earlier call had.
 */
export interface PageFailure<T = unknown> { ok: false; code: PageErrorCode; error: string; data?: T }

/** What read, watch, invoke, fetch and every other call of a page end with. They never throw or
 * reject for what can happen while the page runs. `message` is an action's, in words for people. */
export type PageResult<T> = { ok: true; data: T; message?: string } | PageFailure<T>;

/** An answer to fetch, whatever its status: a 404 is an answer too, so look at `status`. Without
 * one, such as offline, the call itself has failed. */
export interface PageFetchResponse {
  status: number;
  statusText: string;
  /** The URL that answered, after redirects. */
  url: string;
  /** Lower-case names. No cookies. */
  headers: Record<string, string>;
  text: () => string;
  /** Throws a SyntaxError if the body is not JSON. */
  json: () => unknown;
}
