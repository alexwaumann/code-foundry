import calls from "../../../../../internal/bridge/calls.js?raw";
import { pageOperations } from "../../api/pageOperations";
import find from "../../../../../internal/preview/find.js?raw";
import type { PageErrorCode } from "../../pagelib/operations";
import type { ViewClient } from "../../pagelib/view";
import type { PageFailure, PageFetchResponse, PageResult } from "../../pagelib/result";
import client from "./pageClient.js?raw";

/** The actions that take longer than the usual seconds, for the script's own limit of a call: what the
 * daemon also puts in front of calls.js for an HTML page (internal/bridge). */
export const pageTakes = `window.__cfTakes = ${JSON.stringify(Object.fromEntries([...pageOperations].flatMap(([name, op]) => op.takesMs ? [[name, op.takesMs]] : [])))};\n`;

/** The actions that carry a file's contents, and how many bytes of JSON a call of each carries: what the
 * daemon puts in front of calls.js too. */
export const pageCarries = `window.__cfCarries = ${JSON.stringify(Object.fromEntries([...pageOperations].flatMap(([name, op]) => op.sentLimit ? [[name, op.sentLimit]] : [])))};\n`;

/** The client that the app puts into a document, behind what it shares with an HTML page. Those parts
 * are the daemon's, which serves the one in front of bridge.js and writes the other into the page. */
export const pageClient = pageTakes + pageCarries + calls + find + client;

/** What find.js leaves on the window (`__cfFind`) for the client behind it. */
export type PageFind = (page: { send: (type: string, fields: object) => void; chord: (e: KeyboardEvent) => void; nextTask: (run: () => void) => void }) => {
  onFind: ViewClient["onFind"];
  receive: (msg: { type: string }) => void;
};

/** An answer to fetch as the app passes it on. */
export interface FetchAnswer { status: number; statusText: string; url: string; headers: Record<string, string>; body: string }

/** What that script leaves on the window (`__cfCalls`) for the client behind it. */
export interface PageCalls {
  limits: Readonly<Record<"readArgs" | "invokeArgs" | "readMs" | "invokeMs" | "callMs" | "answerMs" | "calls" | "reads" | "waiting" | "watches" | "fetches" | "fetchGraceMs", number>>;
  /** How long a page waits for the app's answer to an action of that name. */
  invokeMs: (name: string) => number;
  /** How many bytes of JSON the arguments of an action of that name may take: limits.invokeArgs, or what one that carries a file's contents carries. */
  invokeArgs: (name: string) => number;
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
