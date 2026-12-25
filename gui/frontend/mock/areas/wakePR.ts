/**
 * internal/command wake_pr.go: a pull request that a thread waits for, or snoozes until
 * (thread.subscribe, thread.unsubscribe, thread.snooze), is named like any other: repo
 * (owner/name) and number. The store takes it as owner/name#123.
 */
import { CommandError } from "../errors";
import { goQuote } from "../invoke";
import { trimSpace } from "../goStrings";

/**
 * wakePR is the pull request repo and number name, owner/name#123, or "" for none. One without
 * the other is an error, unless alone is the number's meaning without a repo (thread.snooze:
 * one of the thread's own pull requests), which then comes back as "#123".
 */
export function wakePR(a: Record<string, string | undefined>, alone: boolean): string {
  const repo = trimSpace(a.repo ?? "");
  const hasNumber = a.number !== undefined;
  const n = Number(a.number ?? "");
  if (repo === "" && !hasNumber) return "";
  if (repo !== "" && !hasNumber) throw new CommandError("invalid", "give the pull request's number with repo");
  if (!(n > 0)) throw new CommandError("invalid", "a pull request's number is at least 1");
  if (repo === "" && alone) return `#${String(n)}`;
  if (repo === "") throw new CommandError("invalid", "give the pull request's repository, owner/name, with number");
  if (repo.split("/").length !== 2 || repo.startsWith("/") || repo.endsWith("/")) throw new CommandError("invalid", `${goQuote(repo)} is not owner/name`);
  return `${repo}#${String(n)}`;
}
