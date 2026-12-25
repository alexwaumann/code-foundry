import type { PublishOwner } from "@/pagelib/operations";
import type { PublishOwnerView } from "@/lib/publish";
import { daemon, type DaemonConnection } from "./endpoint";
import { read } from "./reads";

/**
 * project.publish-owners for the publish picker (the Add Project dialog's New tab and the
 * publish dialog). Creating and publishing go through project.new and project.publish
 * (stores/publish.ts).
 */

/** How old the daemon's list may be before it asks GitHub again (pageop project.publish-owners). */
export const OWNERS_TTL_MS = 10 * 60 * 1000;

export function toPublishOwnerView(o: PublishOwner): PublishOwnerView {
  return { login: o.login, kind: o.kind === "organization" ? "org" : "user", allowed: [...o.allowed], known: o.known };
}

export interface PublishOwnersResult {
  /** The viewer's account first, then their organizations. */
  owners: PublishOwnerView[];
  /** The list is older than the daemon's TTL (only with allowStale): ask again for a fresh one. */
  stale: boolean;
}

/**
 * The accounts the viewer can publish to. With allowStale the daemon answers its last
 * fetched list at once however old it is (stale says when it is old); otherwise a list
 * older than its TTL is fetched again first.
 */
export async function listPublishOwners(opts: { allowStale?: boolean } = {}, conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<PublishOwnersResult> {
  const res = await read("project.publish-owners", { allowStale: opts.allowStale }, { conn, signal });
  // Only a list taken however old it is can be stale.
  const stale = !!opts.allowStale && (!res.fetchedAt || Date.now() - Date.parse(res.fetchedAt) > OWNERS_TTL_MS);
  return { owners: res.items.map(toPublishOwnerView), stale };
}
