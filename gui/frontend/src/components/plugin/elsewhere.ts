import { FINDER_BUNDLE_ID } from "@/api/gitops";
import { openInEditor } from "@/components/viewer/fileActions";
import { runCommand } from "@/stores/commands";
import { openUrl } from "@/stores/gh";
import type { ProvidedView } from "@/stores/pluginViews";
import { useProjectsStore } from "@/stores/projects";
import type { PageLocation } from "./PluginPageBody";
import type { Elsewhere } from "./StateNotice";

/** A pull request target, pr:owner/name#42, as its page on GitHub. */
function pullRequestUrl(target: string): string | null {
  const m = /^pr:([^/#]+\/[^/#]+)#(\d+)$/.exec(target);
  return m ? `https://github.com/${m[1] ?? ""}/pull/${m[2] ?? ""}` : null;
}

/** The folder of a worktree target, worktree:[<thread:heading, encoded>:]<path>. */
function worktreePath(target: string): string | null {
  const rest = target.startsWith("worktree:") ? target.slice("worktree:".length) : "";
  const path = rest.startsWith("/") ? rest : rest.slice(rest.indexOf(":") + 1);
  return path.startsWith("/") ? path : null;
}

/**
 * Where what a built-in view shows opens without it (StateNotice BuiltInFailure): the pull
 * requests on GitHub, a file in the editor, a checkout, a project or a workspace in Finder. Null
 * when the target names nothing that opens elsewhere. A global view has no target, so its page is
 * its location's.
 */
export function elsewhereOf(view: ProvidedView, target: string, location?: PageLocation): Elsewhere | null {
  switch (view) {
    case "prs":
      return { label: "Open on GitHub", run: () => void openUrl("https://github.com/pulls") };
    case "pr": {
      const url = pullRequestUrl(target);
      return url ? { label: "Open on GitHub", run: () => void openUrl(url) } : null;
    }
    case "file": {
      const file = target.startsWith("file:/") ? target.slice("file:".length) : "";
      return file ? { label: "Open in Editor", run: () => { openInEditor({ project: "", dir: file.slice(0, file.lastIndexOf("/")) || "/", file }); } } : null;
    }
    case "diff": {
      const url = pullRequestUrl(target);
      if (url) return { label: "Open on GitHub", run: () => void openUrl(`${url}/files`) };
      const path = worktreePath(target);
      return path ? { label: "Open in Finder", run: () => void runCommand("file.open-in", { base: path, app: FINDER_BUNDLE_ID }) } : null;
    }
    case "projects": {
      const at = (location ?? {}) as { project?: string; workspace?: string };
      // The project's folder is looked up at the click: the page can be open before the list.
      if (at.project) {
        const id = at.project;
        return { label: "Open in Finder", run: () => {
          const base = useProjectsStore.getState().byId[id]?.path;
          if (base) void runCommand("file.open-in", { base, app: FINDER_BUNDLE_ID });
        } };
      }
      return at.workspace ? { label: "Open in Finder", run: () => void runCommand("file.open-in", { workspace: at.workspace ?? "", app: FINDER_BUNDLE_ID }) } : null;
    }
  }
}
