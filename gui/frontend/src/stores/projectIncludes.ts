import { Code, ConnectError } from "@connectrpc/connect";
import { formatPatterns, patternErrorText } from "@/lib/includePatterns";
import { runCommandForResult } from "./commands";
import { projectContext } from "./context";

const invalidArgument = (err: unknown) => err instanceof ConnectError && err.code === Code.InvalidArgument;

/**
 * project.edit --include-ignored with the project's whole new list ("" when empty). Answers the
 * daemon's message for refused patterns (shown in place, not toasted), or null once set.
 * Other failures are toasted too.
 */
export async function setProjectIncludes(projectId: string, next: readonly string[]): Promise<string | null> {
  let message = "";
  const res = await runCommandForResult(
    "project.edit",
    { project: projectId, "include-ignored": formatPatterns(next) },
    {
      ctx: projectContext(projectId),
      // The list shows the change in place.
      inView: true,
      expected: invalidArgument,
      onError: (m) => {
        message = m;
      },
    },
  );
  return res ? null : patternErrorText(message || "Not saved.");
}
