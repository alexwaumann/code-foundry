/**
 * The GitHub store's argument rules (internal/store/gh), shared by the mock's GhService
 * RPCs and the pr.* commands: slugs, pull request numbers, commit SHAs, reviewer logins,
 * repository-relative paths, and the words of the store's errors.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { PageCallFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import type { PageErrorCode } from "../src/pagelib/operations";
import { goQuote } from "./invoke";

/**
 * A GitHub store error; prDetailCall maps `code` to a ConnectError code (internal/api ghError).
 * `said`: the code a refusal says of itself (internal/refuse), such as changed for a pull request
 * that moved on since it was shown.
 */
export class PrDetailError extends Error {
  constructor(
    readonly code: "not_found" | "failed_precondition" | "invalid_argument" | "permission_denied",
    message: string,
    readonly said?: PageErrorCode,
  ) {
    super(message);
  }
}

const prDetailCodes = {
  not_found: Code.NotFound,
  failed_precondition: Code.FailedPrecondition,
  invalid_argument: Code.InvalidArgument,
  permission_denied: Code.PermissionDenied,
};

/** The Connect error the daemon answers for a store error (internal/api ghError). */
export function ghConnectError(err: PrDetailError): ConnectError {
  const said = err.said ? [{ desc: PageCallFailureSchema, value: { code: err.said } }] : [];
  return new ConnectError(err.message, prDetailCodes[err.code], undefined, said);
}

/** Runs a GitHub RPC or command, mapping PrDetailError to its Connect code. */
export function prDetailCall<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof PrDetailError) throw ghConnectError(err);
    throw err;
  }
}

/** gh.slugRE: an owner/name pair, lower case. */
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9._-]{1,100}$/;

/** gh.NormalizeSlug: trimmed, lower case, owner/name; InvalidArgument otherwise. */
export function normalizeSlug(slug: string): string {
  const s = slug.trim().toLowerCase();
  if (!SLUG_RE.test(s) || s.endsWith("/.") || s.endsWith("/..")) {
    throw new PrDetailError("invalid_argument", `invalid repository slug (want "owner/name"): ${goQuote(slug)}`);
  }
  return s;
}

/** gh.fullKeyOf: the normalized slug, and a positive number. */
export function fullKeyOf(slug: string, number: number): string {
  const s = normalizeSlug(slug);
  if (number <= 0) throw new PrDetailError("invalid_argument", `invalid argument: pull request number ${String(number)}`);
  return s;
}

/** gh.IsCommitSHA: 40 (SHA-1) or 64 (SHA-256) hex digits, either case. */
export function isCommitSha(s: string): boolean {
  return (s.length === 40 || s.length === 64) && /^[0-9a-fA-F]+$/.test(s);
}

/** GitHub's NOT_FOUND for a pull request, as the store wraps it (gh.ErrNotFound). */
export function prNotFound(number: number): PrDetailError {
  return new PrDetailError("not_found", `not found on github: Could not resolve to a PullRequest with the number of ${String(number)}.`);
}

/** gh.reviewerLoginRE and teamSlugRE. */
export const REVIEWER_LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})(?:\[bot\])?$/;
export const TEAM_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** path.Clean, for the repository-relative paths a pull request's file is read at (mock/prDiff.ts). */
export function cleanPath(p: string): string {
  if (p === "") return ".";
  const rooted = p.startsWith("/");
  const out: string[] = [];
  for (const part of p.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!rooted) out.push("..");
    } else out.push(part);
  }
  const joined = out.join("/");
  if (rooted) return `/${joined}`;
  return joined === "" ? "." : joined;
}
