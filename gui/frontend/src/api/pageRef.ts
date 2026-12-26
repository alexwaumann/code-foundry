import type { MessageInitShape } from "@bufbuild/protobuf";
import type { PageRefSchema } from "@/gen/codefoundry/v1/data_pb";

/** How the window names a page to the daemon (PageRef): only the window's credential is heard. */
export type PageRefInit = MessageInitShape<typeof PageRefSchema>;

/** An HTML page: by its path alone in a frame, or by the document that the window was given;
 * for a one-shot read, in the view that reads (viewId). */
export const htmlPageRef = (page: { path: string; artifactId?: string; documentId?: string; viewId?: string }): PageRefInit =>
  ({ page: { case: "html", value: page } });

/** A plugin's page as it is mounted. `version` is the view's that delivered it, 0 where the call does not go by it. */
export const pluginPageRef = (page: { instance: string; binding: string; version?: number; tabId?: string }): PageRefInit =>
  ({ page: { case: "plugin", value: { ...page, version: BigInt(page.version ?? 0) } } });
