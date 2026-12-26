import type { ArtifactDocument } from "./page";
import { pageOperations } from "./pageOperations";
import { runPageAct, type EndAct, type PageAct } from "./pageActRun";
import { htmlPageRef } from "./pageRef";
import type { PageResult } from "@/pagelib/result";

/** What a trusted page that is not a plugin's may run. The daemon checks again, with the
 * arguments. */
export const artifactActions: readonly string[] = [...pageOperations]
  .flatMap(([name, op]) => op.kind !== "read" && !op.pluginPagesOnly ? [name] : []);

/** One action of a trusted HTML file: the page's act (runPageAct). */
export function runArtifactAction(doc: ArtifactDocument, action: PageAct, lifetime: AbortSignal, end: EndAct): Promise<PageResult<unknown>> {
  return runPageAct(htmlPageRef(doc), action, lifetime, end);
}
