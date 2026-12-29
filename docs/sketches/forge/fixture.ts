import { addQuestion, addRequest, addTask, line, makeThread, type Model } from "./model.ts";

// A few overlapping jobs make the scope of each action visible. The upgrade example
// exposes the very same resident record on either side of the switch.
export function example(): Model {
  const m: Model = { threads: [], requests: [], tasks: [], decisions: [], serial: 10 };
  const docs = makeThread(m, "Release notes", "ember", "foundry-site", "Publish the 0.20 notes once.", "release");
  const notes = addRequest(m, docs, "Summarize merged changes", "Draft release notes and verify the links.");
  notes.outcome = "Release notes reviewed. All 36 links checked.";
  docs.settled = "Shipped the 0.20 notes. Grouped changes by feature and checked every pull request link.";
  line(docs, "you", notes.goal);
  line(docs, "ember", notes.outcome);
  line(docs, "marker", "Settled · Dec 18");

  const general = makeThread(m, "General", "ember", "", "Carry small fixes and ongoing follow-ups across projects.", "resident");
  general.legacy = true;
  line(general, "you", "Can you check the tab title fix after a restart?");
  const old = addRequest(m, general, "Check tab titles after restart", "Verify that the selected project survives a restart.");
  old.outcome = "Kept the restored title and verified it in both themes.";
  line(general, "ember", old.outcome);
  line(general, "you", "Please keep an eye on the launch tests too.");
  const smoke = addRequest(m, general, "Check the launch tests", "Review the macOS smoke tests on a fresh home.");
  addTask(m, smoke, "Launch on a clean home", "Checking the restored window against a clean launch.", "code-foundry");
  line(general, "ember", "The launch check is running on a clean home. I’ll bring back anything that needs a decision.");
  line(general, "request", smoke.title, smoke.id);

  const sec = makeThread(
    m,
    "Security patches",
    "ember",
    "foundry-api",
    "Track dependency updates for the service and desktop client.",
    "security",
  );
  const patch = addRequest(m, sec, "Update the runtime", "Check compatibility and prepare the dependency update.");
  line(sec, "you", "Check the runtime update in the service and desktop client. We haven’t picked the release line yet.");
  const target = addTask(m, patch, "Runtime update", "Checking supported releases before opening the patch.", "foundry-api");
  addTask(m, patch, "Verify dependency pins", "Checking the lockfile on the current release.", "code-foundry");
  line(sec, "ember", "The version check is running. I need a release target before preparing the patch.");
  line(sec, "request", patch.title, patch.id);
  addQuestion(
    m,
    patch,
    [target],
    "Which releases should get the update?",
    "The current release is still supported. Including it adds a second compatibility pass.",
    ["Both supported lines", "Next release only"],
    "Prepare the update on both supported release lines.",
    "Existing installations still depend on the current line.",
  ).example = "runtime";

  const ui = makeThread(
    m,
    "Workspace redesign",
    "thread",
    "code-foundry",
    "Keep busy workspaces easy to scan. Preserve keyboard navigation and existing project headers.",
    "workspace",
  );
  ui.branch = "feat/workspace";
  line(ui, "you", "How could we make the sidebar quieter without missing a thread that needs me?");
  line(ui, "agent", "Keep the project headers. Collapse quiet projects, then make a clear exception for threads that need a decision.");
  ui.role = "ember";
  line(ui, "marker", "Promoted to Ember");
  line(ui, "you", "Keep the project headers. Take this through review.");
  const redesign = addRequest(
    m,
    ui,
    "Simplify the sidebar",
    "Preserve project headers and keep the keyboard order consistent with what is visible.",
  );
  const layout = addTask(m, redesign, "Sidebar layout", "A collapsed project could still show rows waiting on you.");
  const keys = addTask(m, redesign, "Keyboard navigation", "I need the visibility rule before I can set the arrow key order.");
  const sw = addRequest(m, ui, "Polish the project switcher", "Restore each project’s previous selection when switching.");
  addTask(m, sw, "Project switcher", "Checking that selection survives switching projects.");
  line(ui, "ember", "The switcher is underway. One decision affects both the sidebar and keyboard navigation.");
  line(ui, "request", redesign.title, redesign.id);
  const d = addQuestion(
    m,
    redesign,
    [layout, keys],
    "What stays visible when a project is collapsed?",
    "The keyboard should visit every visible row. This choice sets the order for both agents.",
    ["Threads needing input", "A count only"],
    "Show only threads that need input in a collapsed project.",
    "You can see the blocker and jump to it without expanding the project.",
    "Sidebar layout",
  );
  d.example = "layout";
  d.versions.unshift({
    text: "Keep project headers visible when collapsed.",
    reason: "They are the stable keyboard targets.",
    author: "You",
    accepted: true,
  });
  d.versions[1]!.text = "Keep the header and show only threads that need input.";
  line(ui, "activity", "Held two assignments for one shared decision. The project switcher can continue.");
  for (const [i, t] of m.tasks.entries()) t.since -= 60_000 * (i + 2);

  const search = makeThread(m, "Find stale search results", "thread", "foundry-site", "", "search");
  search.branch = "fix/search-cache";
  line(search, "you", "Trace why renamed pages show up twice in search.");
  line(
    search,
    "agent",
    "The index keeps the previous slug until the next rebuild. I’d add a regression case for renaming and invalidate both keys.",
  );
  const dict = makeThread(
    m,
    "Faster dictation",
    "thread",
    "code-foundry",
    "Measure startup latency and prepare the model lifetime change. Confirm the idle policy with me first.",
    "dictation",
  );
  dict.branch = "perf/dictation";
  line(dict, "you", "The first word takes forever after I start dictating. Can we work out why before changing anything?");
  line(dict, "activity", "Read model setup and the first recording path");
  line(
    dict,
    "agent",
    "The first recording pays for loading the model. A second recording reuses it. Keeping it warm would speed up repeated edits, at the cost of holding memory.",
  );
  line(dict, "you", "How would you split the work?");
  line(
    dict,
    "agent",
    "I’d measure cold and warm starts in one thread. A second can prepare the model lifetime change once we agree on the idle policy. Keep the benchmark independent so we can check the result.",
  );
  return m;
}
