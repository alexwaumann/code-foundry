import { pageOperations } from "./pageOperations";

/** What a trusted page that is not a plugin's may read. The daemon checks again. */
export const artifactReads: readonly string[] = [...pageOperations]
  .flatMap(([name, op]) => op.kind === "read" && op.needs !== "plugin" ? [name] : []);

/** What the read returns works only while the page is open, so the daemon must know that it is. */
export function needsOpenPage(name: string): boolean {
  return !!pageOperations.get(name)?.whileOpen;
}

export function isArtifactRead(name: string, watch = false): boolean {
  return artifactReads.includes(name) && (!watch || !!pageOperations.get(name)?.watch);
}
