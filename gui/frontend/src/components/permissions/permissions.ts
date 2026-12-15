import {
  Activity, CircleHelp, FolderGit2, GitMerge, GitPullRequest, ListPlus, MessageSquareCheck, MessagesSquare, Pin, RefreshCw, type LucideIcon,
} from "lucide-react";

export interface Permission {
  section: string;
  icon: LucideIcon;
  title: string;
  detail: string;
}

interface Entry extends Permission {
  name: string;
  source: string;
}

const changes = "Changes and posts";
const behavior = "App behavior";
const read = "Read access";

// Match the daemon's descriptions exactly
// so a changed grant never silently inherits an older, narrower explanation.
// Catalog order is presentation order, independent of the daemon's request order.
const catalog: Entry[] = [
  {
    name: "pr.manage", section: changes, icon: GitMerge, title: "Merge or revert pull requests",
    detail: "Also allows auto-merge, deletion of merged branches, status changes and checklist edits.",
    source: "edit checklists, change PR status, merge, enable auto-merge, revert and delete merged branches",
  },
  {
    name: "pr.review", section: changes, icon: MessageSquareCheck, title: "Review pull requests",
    detail: "Post comments, submit reviews or ask others to review.",
    source: "comment, submit reviews and request reviewers",
  },
  {
    name: "threads.manage", section: changes, icon: Pin, title: "Organize threads",
    detail: "Rename, pin or archive threads.",
    source: "rename, pin and archive threads",
  },
  {
    name: "pr.tasks", section: behavior, icon: ListPlus, title: "Open pull request task dialogs",
    detail: "You decide whether to link a thread or start an agent task.",
    source: "open dialogs to link threads or start agent tasks for pull requests",
  },
  {
    name: "background.active", section: behavior, icon: RefreshCw, title: "Receive updates in the background",
    detail: "Keep this tab active while you work in other tabs.",
    source: "keep open tabs active in the background to receive updates",
  },
  {
    name: "pr.read", section: read, icon: GitPullRequest, title: "View pull requests",
    detail: "See branches, files, reviews and checks. Open related links.",
    source: "read pull requests, branches, files, reviews and checks, and open related links",
  },
  {
    name: "threads.read", section: read, icon: MessagesSquare, title: "View threads",
    detail: "See thread details, activity, pending questions and permission requests.",
    source: "read thread details, activity, pending questions and permission requests",
  },
  {
    name: "projects.read", section: read, icon: FolderGit2, title: "View projects",
    detail: "See workspaces, worktrees, Git activity and project runs.",
    source: "read projects, workspaces, worktrees, Git activity and project runs",
  },
  {
    name: "app.read", section: read, icon: Activity, title: "View app settings and activity",
    detail: "Read settings and see app updates and plugin activity.",
    source: "read settings, update and plugin activity",
  },
];

export function permissionRows(requests: readonly { name: string; description: string }[]): Permission[] {
  const rows = requests.map((request): [number, Permission] => {
    const rank = catalog.findIndex(item => item.source === request.description && item.name === request.name);
    const entry = catalog[rank];
    // Unknown requests come before known groups.
    return entry ? [rank, entry] : [-1, {
      section: "Other permissions", icon: CircleHelp, title: request.name, detail: request.description,
    }];
  });
  return rows.sort(([a], [b]) => a - b).map(([, row]) => row);
}
