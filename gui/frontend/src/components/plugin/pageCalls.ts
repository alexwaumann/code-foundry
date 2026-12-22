import calls from "../../../../../internal/bridge/calls.js?raw";
import find from "../../../../../internal/preview/find.js?raw";
import type { PageErrorCode } from "../../pagelib/operations";
import type { ViewClient } from "../../pagelib/view";
import type { PageFailure, PageFetchResponse, PageResult } from "../../pagelib/result";
import client from "./pageClient.js?raw";

/** The client that the app puts into a document, behind what it shares with an HTML page. Those parts
 * are the daemon's, which serves the one in front of bridge.js and writes the other into the page. */
export const pageClient = calls + find + client;

/** What find.js leaves on the window (`__cfFind`) for the client behind it. */
export type PageFind = (page: { send: (type: string, fields: object) => void; chord: (e: KeyboardEvent) => void; nextTask: (run: () => void) => void }) => {
  onFind: ViewClient["onFind"];
  receive: (msg: { type: string }) => void;
};

/** An answer to fetch as the app passes it on. */
export interface FetchAnswer { status: number; statusText: string; url: string; headers: Record<string, string>; body: string }

/** What that script leaves on the window (`__cfCalls`) for the client behind it. */
export interface PageCalls {
  limits: Readonly<Record<"readArgs" | "invokeArgs" | "readMs" | "invokeMs" | "calls" | "reads" | "waiting" | "watches" | "fetches" | "fetchGraceMs", number>>;
  failure: (code: PageErrorCode, error: string) => PageFailure;
  cancelled: () => PageFailure;
  timedOut: (what: string, ms: number) => PageFailure;
  tooManyWaiting: () => PageFailure;
  tooManyWatches: () => PageFailure;
  wrongOptions: (options: unknown) => PageFailure | null;
  checked: (name: unknown, args: unknown, options: unknown, limit: number) => { args: object; failure?: never } | { failure: PageFailure };
  watchKey: (name: string, args: object, select?: readonly string[]) => string;
  same: (a: unknown, b: unknown) => boolean;
  nextTask: (run: () => void) => void;
  afterValues: (goOn: () => void) => void;
  request: (url: unknown, init: unknown) => { args: Omit<FetchAnswer, "status" | "statusText"> & { method: string; timeout: number }; host: string; failure?: never } | { failure: PageFailure };
  answered: (host: string, result: PageResult<FetchAnswer>) => PageResult<PageFetchResponse>;
  copyText: (text: string) => Promise<boolean>;
}
