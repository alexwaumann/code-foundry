/**
 * The Add Project dialog's question about a folder that holds git repositories: the line under
 * its title and the line under each of its two choices.
 */

/** The line under "As a workspace": what happens to the n repositories inside. */
export function workspaceChoiceLine(n: number): string {
  return n === 1
    ? "The repository becomes a project. This folder holds its instructions and skills."
    : `The ${String(n)} repositories become projects. This folder holds their shared instructions and skills.`;
}

/** The line under "As one project". */
export function projectChoiceLine(n: number): string {
  return n === 1 ? "No git features for the repository inside." : "No git features for the repositories inside.";
}

/** The rest of the line under the title, after the folder: how many repositories are inside. */
export function folderChoiceHeading(n: number): string {
  return n === 1 ? "has a repository inside" : `has ${String(n)} repositories inside`;
}
