import {
  Activity, Bell, CircleHelp, Command, Flag, Focus, FolderGit2, GitMerge, GitPullRequest,
  KeyRound, Link2, ListPlus, MessageSquareCheck, MessageSquarePlus, MessagesSquare, Pin,
  Radio, RefreshCw, Send, ShieldAlert, SlidersHorizontal, SquarePlus, SquareTerminal,
  Terminal, Unlink, type LucideIcon,
} from "lucide-react";

export interface Permission {
  section: string;
  icon: LucideIcon;
  title: string;
  detail: string;
  code?: string;
}

interface Entry extends Permission {
  name?: string;
  source: string;
}

export const fullControl = "Full control";
const changes = "Changes and posts";
const sessions = "Sessions and storage";
const terminals = "Terminals";
const behavior = "App behavior";
const read = "Read access";

// Plugin confirmations contain prose only. Match Permissions.Describe exactly
// so a changed grant never silently inherits an older, narrower explanation.
// Catalog order is presentation order, independent of the daemon's request order.
const catalog: Entry[] = [
  {
    section: fullControl, icon: ShieldAlert, title: "Full control of Code Foundry",
    detail: "This plugin can manage other plugins and delete their secrets. It receives the daemon endpoint and token.",
    source: "full control of Code Foundry, including managing other plugins and deleting their secrets (it gets the daemon's endpoint and token)",
  },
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
    section: changes, icon: Send, title: "Send messages to threads",
    detail: "Send a message using", code: "thread.send",
    source: "run Code Foundry commands: thread.send",
  },
  {
    name: "threads.manage", section: changes, icon: Pin, title: "Organize threads",
    detail: "Rename, pin or archive threads.",
    source: "rename, pin and archive threads",
  },
  {
    section: changes, icon: Flag, title: "Flag threads for attention",
    detail: "Mark a thread as needing attention or report an error.",
    source: "raise threads to needs-attention or error",
  },
  {
    section: sessions, icon: SlidersHorizontal, title: "Change how new Claude sessions start",
    detail: "Add environment variables, PATH entries and directories to new sessions.",
    source: "add environment variables, PATH entries and directories to new Claude sessions",
  },
  {
    section: sessions, icon: MessageSquarePlus, title: "Start and control Claude threads",
    detail: "This applies only to threads the plugin creates.",
    source: "start and drive its own Claude threads",
  },
  {
    section: sessions, icon: KeyRound, title: "Save secrets in your Keychain",
    detail: "Store this plugin’s own secrets under", code: "code-foundry-plugin",
    source: "keep secrets in your Keychain (its own, under code-foundry-plugin)",
  },
  {
    name: "terminals.open", section: terminals, icon: SquareTerminal, title: "Open and link terminals",
    detail: "Open terminals and manage which ones are linked to this plugin’s tasks.",
    source: "open terminals and manage links to this plugin's task terminals",
  },
  {
    section: terminals, icon: Terminal, title: "Open terminals",
    detail: "Create terminals for this plugin’s own use.",
    source: "open its own terminals",
  },
  {
    section: terminals, icon: SquarePlus, title: "Open a task terminal",
    detail: "Open a terminal for a plugin task or bring it to the front.", code: "companion.open",
    source: "open or focus a terminal for a plugin task (companion.open)",
  },
  {
    section: terminals, icon: Focus, title: "Show a linked terminal",
    detail: "Bring a task’s existing terminal to the front.", code: "companion.focus",
    source: "focus an existing terminal linked to a plugin task (companion.focus)",
  },
  {
    section: terminals, icon: Unlink, title: "Unlink a terminal",
    detail: "Remove the link to a task without stopping the terminal.", code: "companion.detach",
    source: "detach a terminal from a plugin task and leave it running (companion.detach)",
  },
  {
    section: terminals, icon: Link2, title: "Check terminal links",
    detail: "See whether a plugin task has a terminal attached.", code: "companion.status",
    source: "check whether a plugin task has a linked terminal (companion.status)",
  },
  {
    name: "pr.tasks", section: behavior, icon: ListPlus, title: "Open pull request task dialogs",
    detail: "You decide whether to link a thread or start an agent task.",
    source: "open dialogs to link threads or start agent tasks for pull requests",
  },
  {
    section: behavior, icon: Bell, title: "Post notifications",
    detail: "Notification buttons can run plugin commands, send messages, start threads or open links.",
    source: "post notifications, whose buttons can run its commands, send text to a thread, start a thread or open a link",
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

export function permissionRows(requests: readonly (string | { name: string; description: string })[]): Permission[] {
  const commands = "run Code Foundry commands: ";
  const events = "read events: ";
  const rows = requests.map((request): [number, Permission] => {
    const plugin = typeof request === "string";
    const source = plugin ? request : request.description;
    const rank = catalog.findIndex(item => item.source === source && (plugin || item.name === request.name));
    const entry = catalog[rank];
    if (entry) return [entry.section === fullControl ? -2 : rank, entry];
    // Keep every command glob and event source visible, even for mixed grants.
    if (plugin && source.startsWith(commands)) {
      return [0, {
        section: changes, icon: Command, title: "Run Code Foundry commands",
        detail: "Allowed commands", code: source.slice(commands.length),
      }];
    }
    if (plugin && source.startsWith(events)) {
      return [catalog.length, {
        section: read, icon: Radio, title: "Receive event updates",
        detail: "Event sources", code: source.slice(events.length),
      }];
    }
    // Unknown requests come immediately after full control, before known groups.
    return [-1, {
      section: "Other permissions", icon: CircleHelp,
      title: plugin ? "Additional permission" : request.name, detail: source,
    }];
  });
  return rows.sort(([a], [b]) => a - b).map(([, row]) => row);
}
