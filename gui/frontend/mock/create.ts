/**
 * ProjectService.ListPublishOwners, and the project.new, project.publish and
 * project.delete commands (the Add Project dialog's New tab and the
 * publish dialog).
 *
 * - Create makes a git project on main at ~/.code-foundry/projects/<name>; the daemon's
 *   name rules (src/lib/publish.ts); a name taken by any project path is AlreadyExists.
 * - ListPublishOwners: the user "dev" (Public/Private), "octo-org" with a known policy
 *   (Public and Internal only), "acme" whose policy GitHub does not show (all three).
 * - Publish takes ~400ms. It fails like gh when the visibility is private for octo-org
 *   or the name is "taken"; otherwise the project gets origin and the dev/<name> slug.
 * - Delete removes a project directly under ~/.code-foundry/projects (what Create makes)
 *   and refuses any other, one whose folder holds another project or worktree, and one
 *   being published, like the daemon. With untouched (the Add Project dialog's), a project
 *   named "touched" stays: its folder holds notes.md, more than Create made.
 *
 * The commands are mock/areas/projects.ts.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate, type Timestamp } from "@bufbuild/protobuf/wkt";
import { PublishOwnerKind, RepositoryVisibility, type PublishOwnerSchema } from "../src/gen/codefoundry/v1/project_pb";
import { goQuote } from "./invoke";
import { PROJECTS } from "./clone";
import { pageReadFailed } from "./pageReadFailed";

type PublishOwnerInit = MessageInitShape<typeof PublishOwnerSchema>;

const { PUBLIC, INTERNAL, PRIVATE } = RepositoryVisibility;

export const publishOwners: PublishOwnerInit[] = [
  { login: "dev", kind: PublishOwnerKind.USER, allowed: [PUBLIC, PRIVATE], known: true },
  { login: "acme", kind: PublishOwnerKind.ORGANIZATION, allowed: [PUBLIC, INTERNAL, PRIVATE], known: false },
  { login: "octo-org", kind: PublishOwnerKind.ORGANIZATION, allowed: [PUBLIC, INTERNAL], known: true },
];

/** The refusals the mock plays, in the words the daemon says them (newproject ghSaid). */
export const GH_PRIVATE_REFUSED =
  "Repository creation failed: Private repositories are disabled for this organization. Visibility must be public or internal.";
export const ghNameTaken = (owner: string, name: string) => `${owner} already has a repository named ${name}`;

/** What World offers this module (mock/world.ts). */
export interface ProjectWorld {
  projectPaths(): string[];
  projectInfo(id: string): { name: string; path: string; git: boolean; remotes: string[] } | undefined;
  addCreated(name: string, path: string): { id: string; name: string; path: string };
  setOrigin(id: string, slug: string): void;
  removeProject(id: string): void;
}

/** When the mock first fetched the list, as the gh store keeps it: it never goes stale here. */
let ownersFetchedAt: Date | undefined;

export function listPublishOwners(): { owners: PublishOwnerInit[]; stale: boolean; fetchedAt: Timestamp } {
  ownersFetchedAt ??= new Date();
  return { owners: publishOwners, stale: false, fetchedAt: timestampFromDate(ownersFetchedAt) };
}

/** Projects being published (the store's claim): Publish and Delete refuse them meanwhile. */
const publishing = new Set<string>();

/**
 * project.delete. `nested` is the store's nestedIn: another
 * project, or a worktree of one, inside the folder ("" when none).
 */
export function deleteProject(
  world: ProjectWorld,
  projectId: string,
  nested?: (path: string) => { what: string; path: string } | undefined,
  untouched = false,
): void {
  const project = world.projectInfo(projectId);
  if (!project) throw new ConnectError(`project not found: "${projectId}"`, Code.NotFound);
  if (project.path.slice(0, project.path.lastIndexOf("/")) !== PROJECTS) {
    throw new ConnectError(`failed precondition: ${project.path} is not in the projects directory ${PROJECTS}`, Code.FailedPrecondition);
  }
  const held = nested?.(project.path);
  if (held) throw new ConnectError(`failed precondition: ${project.name} holds ${held.what} at ${held.path}; deleting its folder would delete that too`, Code.FailedPrecondition);
  if (publishing.has(projectId)) throw pageReadFailed(`failed precondition: ${project.name} is being published`, "unavailable");
  if (untouched && project.name.toLowerCase() === "touched") {
    throw new ConnectError(`failed precondition: ${project.path} holds notes.md, so it stays where it is`, Code.FailedPrecondition);
  }
  world.removeProject(projectId);
}

/** gh.NormalizeSlug's check: a GitHub owner/name, compared in lower case. */
export function validSlug(slug: string): boolean {
  const s = slug.trim().toLowerCase();
  return /^[a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9._-]{1,100}$/.test(s) && !s.endsWith("/.") && !s.endsWith("/..");
}

/** newproject.ValidateName, in the daemon's words (the GUI's are src/lib/publish.ts). */
function nameError(name: string): string {
  if (name === "") return "a project name is required";
  if (Buffer.byteLength(name, "utf8") > 100) return "a project name has at most 100 characters";
  if (name.startsWith(".")) return 'a project name cannot start with "."';
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return `${goQuote(name)}: a project name has only letters, digits, "-", "_" and "."`;
  return "";
}

/** project.new. */
export function createProject(world: ProjectWorld, name: string): { id: string; name: string; path: string } {
  const why = nameError(name);
  if (why) throw new ConnectError(`invalid argument: ${why}`, Code.InvalidArgument);
  const path = `${PROJECTS}/${name}`;
  if (world.projectPaths().some((p) => p.toLowerCase() === path.toLowerCase())) throw new ConnectError(`${path} already exists`, Code.AlreadyExists);
  return world.addCreated(name, path);
}

const visibilityNames: Record<string, string> = { public: "public", internal: "internal", private: "private" };


/** project.publish (newproject.Store.Publish). */
export async function publishProject(world: ProjectWorld, projectId: string, rawOwner: string, rawName: string, visibility: string): Promise<{ name: string; slug: string }> {
  const vis = visibilityNames[visibility.toLowerCase()];
  if (!vis) throw new ConnectError(`invalid argument: visibility "${visibility}" (want public, internal or private)`, Code.InvalidArgument);
  const project = world.projectInfo(projectId);
  if (!project) throw new ConnectError(`project not found: "${projectId}"`, Code.NotFound);
  const owner = rawOwner.trim();
  const ghName = rawName.trim() || project.name;
  if (!owner) throw new ConnectError("invalid argument: a GitHub owner is required", Code.InvalidArgument);
  const slug = `${owner}/${ghName}`;
  if (!validSlug(slug)) throw new ConnectError(`invalid argument: "${slug}" is not a valid GitHub owner/name`, Code.InvalidArgument);
  if (!project.git) throw new ConnectError(`failed precondition: ${project.name} is not a git repository; initialize git first`, Code.FailedPrecondition);
  if (project.remotes.includes("origin")) throw new ConnectError(`failed precondition: ${project.name} already has an origin remote`, Code.FailedPrecondition);
  if (publishing.has(projectId)) throw pageReadFailed(`failed precondition: ${project.name} is being published`, "unavailable");
  publishing.add(projectId);
  try {
    await new Promise((r) => setTimeout(r, 400));
    if (owner === "octo-org" && vis === "private") throw new ConnectError(GH_PRIVATE_REFUSED, Code.Unknown);
    if (ghName.toLowerCase() === "taken") throw new ConnectError(ghNameTaken(owner, ghName), Code.Unknown);
    world.setOrigin(projectId, slug);
    return { name: project.name, slug };
  } finally {
    publishing.delete(projectId);
  }
}
