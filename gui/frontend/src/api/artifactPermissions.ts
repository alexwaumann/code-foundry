import { invokeCommand, type UiContextView } from "./command";

export interface ArtifactIdentity {
  path: string;
  artifactId: string;
  documentId?: string | undefined;
}

export interface ArtifactPermission {
  name: string;
  description: string;
  decision: "allow" | "deny";
}

export interface ArtifactReview extends ArtifactIdentity {
  revision: string;
  groups: readonly ArtifactPermission[];
}

/** Only saved answers belong in the editor. Never display another document's
 * decisions, a partial batch or an unanswered request as an editable grant. */
export function readArtifactReview(json: string, identity: ArtifactIdentity): ArtifactReview {
  const invalid = new Error("Could not verify this artifact’s permissions. Reopen the page and try again.");
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw invalid;
  }
  if (!raw || typeof raw !== "object") throw invalid;
  const { path, artifact_id, document_id, revision, groups } = raw as Record<string, unknown>;
  if (!identity.artifactId || !identity.path || path !== identity.path || artifact_id !== identity.artifactId ||
      (identity.documentId && document_id !== identity.documentId) ||
      typeof revision !== "string" || !revision || !Array.isArray(groups)) throw invalid;
  const seen = new Set<string>();
  const answers = (groups as unknown[]).map((item): ArtifactPermission => {
    if (!item || typeof item !== "object") throw invalid;
    const { name, description, decision } = item as Record<string, unknown>;
    if (typeof name !== "string" || !/^[a-z][a-z0-9.-]*$/.test(name) || seen.has(name) ||
        typeof description !== "string" || !description || (decision !== "allow" && decision !== "deny")) throw invalid;
    seen.add(name);
    return { name, description, decision };
  });
  return { ...identity, revision, groups: answers };
}

export async function getArtifactReview(identity: ArtifactIdentity, ctx: UiContextView, signal: AbortSignal): Promise<ArtifactReview> {
  const res = await invokeCommand("page.permissions.get", ctx, { path: identity.path }, undefined, { signal });
  return readArtifactReview(res.resultJson, identity);
}
