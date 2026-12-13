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
  credentialKeys?: string[];
  credentialServices?: Record<string, string>;
  groups: readonly ArtifactPermission[];
}

export type ArtifactDocument = ArtifactIdentity & { documentId: string };
export type RequestedPermission = Omit<ArtifactPermission, "decision"> & { decision: "allow" | "deny" | "ask" };
export type PermissionReview = { revision: string; groups: readonly RequestedPermission[] };

const groupName = /^[a-z][a-z0-9.-]{0,63}$/;

/** A command encodes repeated flags with newlines. Validate names individually
 * before joining anything. The daemon checks the entire set against its catalog. */
export function validPermissionRequest(groups: unknown): groups is string[] {
  return Array.isArray(groups) && groups.length > 0 && groups.length <= 32 &&
    groups.every((name: unknown) => typeof name === "string" && groupName.test(name)) &&
    new Set(groups).size === groups.length;
}

/** Only saved answers belong in the editor. Never display another document's
 * decisions, a partial batch or an unanswered request as an editable grant. */
export function readArtifactReview(json: string, identity: ArtifactIdentity): ArtifactReview;
export function readArtifactReview(json: string, identity: ArtifactDocument, requested: readonly string[]): PermissionReview;
export function readArtifactReview(json: string, identity: ArtifactIdentity, requested?: readonly string[]): PermissionReview {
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
  const answers = (groups as unknown[]).map((item): RequestedPermission => {
    if (!item || typeof item !== "object") throw invalid;
    const { name, description, decision } = item as Record<string, unknown>;
    if (typeof name !== "string" || !groupName.test(name) || seen.has(name) ||
        typeof description !== "string" || !description || (decision !== "allow" && decision !== "deny" && !(decision === "ask" && requested?.includes(name)))) throw invalid;
    seen.add(name);
    return { name, description, decision };
  });
  if (requested) {
    if (!identity.documentId || requested.some((name) => !seen.has(name))) throw invalid;
    // Previously saved decisions outside this batch stay private to the editor.
    return { revision, groups: answers.filter(({ name }) => requested.includes(name)) };
  }
  const keys = (raw as Record<string, unknown>).credential_keys;
  if (keys !== undefined && (!Array.isArray(keys) || keys.length > 64 ||
    keys.some((key: unknown) => typeof key !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(key)) || new Set(keys).size !== keys.length)) throw invalid;
  const services = (raw as Record<string, unknown>).credential_services;
  if (services !== undefined && (!services || typeof services !== "object" || Array.isArray(services) ||
    Object.entries(services).some(([key, origin]) => !Array.isArray(keys) || !keys.includes(key) || typeof origin !== "string" ||
      !/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/.test(origin)))) throw invalid;
  return { ...identity, revision, groups: answers, ...(keys && { credentialKeys: keys as string[] }),
    ...(services && { credentialServices: services as Record<string, string> }) };
}

export async function getArtifactReview(identity: ArtifactIdentity, ctx: UiContextView, signal: AbortSignal): Promise<ArtifactReview> {
  const res = await invokeCommand("page.permissions.get", ctx, { path: identity.path }, undefined, { signal });
  return readArtifactReview(res.resultJson, identity);
}

export async function getArtifactRequest(identity: ArtifactDocument, groups: readonly string[], ctx: UiContextView, signal: AbortSignal) {
  if (!identity.documentId || !validPermissionRequest(groups)) throw new Error("Invalid permission request");
  const res = await invokeCommand("page.permissions.get", ctx, { path: identity.path, request: groups.join("\n") }, undefined, { signal });
  return readArtifactReview(res.resultJson, identity, groups);
}
