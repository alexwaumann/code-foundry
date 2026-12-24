// Loaded only in the extracted frontend's private mock process. Keep the story in
// data. The components, typography and layout are all the app's own.
import { ThreadState, ThreadStatus } from "./src/gen/codefoundry/v1/thread_lifecycle_pb.ts";
import { ToolCallStatus } from "./src/gen/codefoundry/v1/thread_pb.ts";
import { CheckConclusion, CheckRollupState, CheckStatus, Mergeable, MergeStateStatus } from "./src/gen/codefoundry/v1/gh_pb.ts";
import { AgentSearchStepKind, SearchStatus } from "./src/gen/codefoundry/v1/search_pb.ts";

export const prompt = "Add CSV downloads to the activity page. Start one thread for the API and one for the web app. Have each open a PR, then test the two changes together.";
export const dashboard = "Build a live dashboard for the two export PRs. Show checks and approvals, and let me filter down to what still needs review.";
export const pluginPrompt = "Build me a CSV diff plugin. Let me match rows by transaction ID so I can spot changes even when the rows move.";
export const question = "Why did Download CSV export 38 rows when I could only see 25?";
const ago = seconds => new Date(Date.now() - seconds * 1000);
const branch = "feat/csv-downloads";
const workers = [
  ["web", "Add the download button", 142, "feat/export-ui"],
  ["api", "Build the export endpoint", 86, "feat/export-api"],
];

function pullRequest(w, project, number, title, head, state) {
  const slug = project.githubSlug;
  const approved = number === 142;
  const running = state === "running", failed = state === "failed";
  w.gh.addCardPullRequest(slug, number, title, { head, state: "open", review: approved ? "approved" : "required", requested: approved ? [] : ["demo-reviewer"] });
  const pr = w.gh.findPr(slug, number);
  Object.assign(pr, {
    author: "demo-dev", additions: number === 86 ? 46 : approved ? 10 : 9, deletions: number === 86 ? 2 : approved ? 0 : 1, changedFiles: 1,
    mergeable: Mergeable.MERGEABLE, mergeStateStatus: approved ? MergeStateStatus.CLEAN : MergeStateStatus.BLOCKED,
    checks: { state: running ? CheckRollupState.PENDING : failed ? CheckRollupState.FAILURE : CheckRollupState.SUCCESS,
      total: 6, passed: failed || running ? 5 : 6, failed: +failed, pending: +running, skipped: 0 },
  });
  w.gh.dashboard.authored.push(pr);
  const detail = w.gh.prDetails.detailOf(slug, number);
  const summary = {
    86: "Return every transaction in the selected date range, including rows on later pages.",
    142: "Place Download CSV next to the date filter. Pass the selected range to the export endpoint.",
    145: "Export the posted date in the first column of the CSV.",
  }[number];
  Object.assign(detail, {
    body: "## Summary\n" + summary + "\n\n## Test plan\n- [x] " + (number === 145 ? "Test a purchase that posts the next day" : "Check the download with a custom range") + "\n- [x] Check column order",
    viewerCanUpdate: true, viewerPermission: "admin",
    labels: [{ name: "export", color: "3498db" }, { name: "activity", color: "1a9f68" }],
    checks: ["CSV snapshot", "Unit tests", "Format", "Lint", "Build", "Type check"].map((name, i) => ({
      name, workflow: "CI", startedAt: w.gh.at(90000), completedAt: i === 0 && running ? undefined : w.gh.at(45000),
      status: i === 0 && running ? CheckStatus.IN_PROGRESS : CheckStatus.COMPLETED,
      conclusion: i === 0 && failed ? CheckConclusion.FAILURE : i === 0 && running ? undefined : CheckConclusion.SUCCESS,
    })),
  });
  return { slug, number, url: pr.url, linkedAt: ago(120) };
}

// Transcript rows use the same mock log writer as the worker-card specs.
function conversation(w, id, build) {
  w.logs.script(id, ({ it, tool }) => {
    let age;
    const message = (kind, value, streaming = false) => it({ case: kind, value }, { at: ago(age--), streaming });
    build({
      ask(text, seconds) { age = seconds; message("userMessage", { text }); },
      text(text, streaming) { message("assistantText", { text }, streaming); },
      run(command, output) {
        const done = output !== undefined;
        tool("Bash", { command }, done ? { output } : { status: ToolCallStatus.RUNNING }, { at: ago(age--), until: done ? ago(age--) : undefined });
      },
      end(seconds = 21) { message("turnEnd", { subtype: "success", durationMs: BigInt(seconds * 1000), numTurns: 3, turnCostUsd: .21, costUsd: .21, stopReason: "end_turn" }); },
    });
  });
}

function team(w, scene) {
  const working = scene === "work";
  conversation(w, "lead", ({ ask, run, text, end }) => {
    ask(prompt, working ? 180 : 1200);
    for (const [id, name] of workers) run('code-foundry thread new --notify --name "' + name + '" --prompt "…"', "created thread " + name + " (" + id + ")");
    text(working
      ? "I started two threads in the **Activity** workspace.\n\n- **activity-api** is building the CSV endpoint and testing date ranges.\n- **activity-web** is adding the download button beside the date filter.\n\nI’ll test the web app against the new endpoint when both threads finish."
      : "Both threads finished. The two pull requests are ready for review.\n\n- [activity-api #86](https://github.com/demo/activity-api/pull/86) returns every transaction in the selected date range.\n- [activity-web #142](https://github.com/demo/activity-web/pull/142) adds **Download CSV** beside the date filter.\n\nI tested the two changes together. With **38 transactions** across two pages, the CSV contained all 38 rows.\n\nMerge the API first so the endpoint is available when the button goes live.");
    end(working ? 21 : 1200);
    const plugin = scene.startsWith("plugin-");
    if (!plugin && !["board-read", "board-write", "board"].includes(scene)) return;
    ask(dashboard, plugin && scene !== "plugin-prompt" ? 120 : scene === "board-read" ? 5 : 16);
    text("I’ll connect the page to the pull requests in this workspace.");
    for (const [repo, n] of [["api",86], ["web",142]]) run("gh pr view " + n + " --repo demo/activity-" + repo + " --json reviewDecision,statusCheckRollup", "6 checks");
    if (scene === "board-read") return text("I found both pull requests and their latest check results.", true);
    text("The API needs a reviewer. I’ll add a Needs review filter and subscribe to check updates.");
    run("code-foundry page check rollout.html", "OK");
    run("code-foundry page show rollout.html", scene === "board" || plugin ? "Opened" : undefined);
    if (scene === "board" || plugin) {
      text("The **rollout dashboard is ready**. It tracks both pull requests beside this conversation.\n\n- **activity-api #86** needs a reviewer.\n- **activity-web #142** is approved.\n\nChoose **Needs review** to focus on outstanding work. The checks update as results come in.");
      end(31);
      if (!plugin || scene === "plugin-prompt") return;
      ask(pluginPrompt, scene === "plugin-build" ? 12 : 48);
      text("I’ll build a local plugin you can open in any workspace.");
      run("code-foundry plugin new csv-diff ~ --from pulse", "Created code-foundry-plugin-csv-diff");
      text("I added two ways to compare the exports. I’ll test them with the same 38 transactions in reverse order.");
      run("bun test csv-diff", scene === "plugin-build" ? undefined : "3 passed");
      if (scene === "plugin-build") return;
      run("code-foundry plugin install ~/code-foundry-plugin-csv-diff --enable --follow=false --yes", "running");
      text("**CSV diff is ready.** Open **Compare CSVs** from the **+** menu in any pane. Try the sample exports or paste your own.");
      end(37);
    }
  });
}

function fix(w, scene) {
  conversation(w, "format", ({ ask, run, text, end }) => {
    ask("Use the posted date so the rows match the monthly statement. Add a test for a purchase that posts the next day.", 300);
    run("npm test", "Passed");
    text("The export now reads `postedAt` for each row. A purchase made on May 6 that posts on May 7 exports as **May 7**.\n\nI added a regression test in `export.test.ts` that checks both dates. 9 tests passed locally.\n\nOpened pull request **#145** for review.");
    end();
    if (scene === "pr") return;
    ask("Fix the failing CSV snapshot check on #145 and push the change.", { reproduce: 21, repair: 31, push: 40 }[scene] ?? 60);
    text("I’ll reproduce the failure and compare the snapshot with the export.");
    run("npm test -- export.snapshot", "Expected May 6, received May 7");
    run("git diff", "postedAt");
    if (scene === "reproduce") return text("The failing row is a May 6 purchase that posted on May 7.", true);
    text("The snapshot expects the purchase date. The export now uses the posted date.");
    run("npm test -- export.snapshot -u", "Snapshot updated");
    run("npm test -- export", scene === "repair" ? undefined : "10 tests passed");
    if (scene === "repair") return;
    text("All ten export tests passed locally. I’ll push the updated snapshot to PR #145.");
    run("git push origin feat/csv-format", scene === "push" ? undefined : "Pushed");
    if (scene === "push") return;
    text(scene === "fixed" ? "**All six checks passed.** PR #145 is ready for review."
      : "I updated the snapshot to use the posted date and pushed the fix to **#145**. The checks are running again.");
    end(58);
  });
}

export function seed(w, scene) {
  w.reset();
  const extras = ["repo-sk", "repo-wr"].map(id => w.projectRef(id));
  w.empty();
  w.settings.external({ "threads.default_worktree": "new" }, null);
  const projects = {};
  for (const [key, name] of [["api","activity-api"], ["web","activity-web"], ["design","design-system"]]) {
    projects[key] = w.addClone("demo", name, "/Users/dev/src/" + name);
  }
  for (const project of extras) w.projects.set(project.id, project);
  const { web, api, design } = projects;
  const ws = w.addWorkspace("Activity", [api.id, web.id], { primary: web.id });
  const thread = (id, name, project, seconds, head, extra = {}) => {
    const wt = head ? w.addWorktree(project, head, "origin/main") : project.worktrees[0];
    if (id === "format") Object.assign(wt.status, { upstream: "origin/" + head, behind: 1 });
    return w.addThread({ id, name, projectId: project.id, worktreePath: wt.path, branch: head || "", createdWorktree: !!head,
      model: "claude-opus-5-5[1m]", effort: "medium", createdAt: ago(seconds + 60), lastActivityAt: ago(seconds), held: true, ...extra });
  };
  const checks = ["pr","reproduce","repair","push","checking","request","fixed"].includes(scene);
  const running = ["plugin-build","reproduce","repair","push","board-read","board-write"].includes(scene);
  Object.assign(w.gh.dashboard, { authored: [], reviewed: [], reviewRequested: [], recentlyMerged: [] });
  const link = pullRequest(w, web, 145, "Use posted dates in CSV exports", "feat/csv-format", scene === "fixed" || !checks ? "ok" : ["checking","request"].includes(scene) ? "running" : "failed");
  thread("format", "Format the CSV", web, checks ? 1 : scene === "projects" ? 0 : 2040, "feat/csv-format", { linkedPullRequests: [link], status: checks && running ? ThreadStatus.BUSY : ThreadStatus.IDLE });
  thread("styles", "Update button styles", design, 1680);
  const closed = { state: ThreadState.DISCONNECTED, disconnectReason: "closed" };
  thread("old", "Review layout", design, 6000, "", { ...closed, archivedAt: ago(5400) });
  for (const id of ["chart", "header"]) thread(id, "Review " + id, design, 4800, "", { ...closed, snoozedUntil: ago(-9000) });
  if (scene === "projects") return ws.id;
  const working = scene === "work";
  for (const [id, name, number, head] of workers) {
    const links = working ? [] : [pullRequest(w, projects[id], number, id === "api" ? "Export transactions by date range" : "Add the CSV download button", head, scene.startsWith("board") && id === "api" ? "running" : "ok")];
    const age = working ? (id === "web" ? 150 : 120) : id === "web" ? 1140 : 1080;
    thread(id, checks ? (id === "api" ? "Check the export API" : "Add export button") : name, projects[id], checks ? (id === "api" ? 960 : 180) : age, head, {
      createdAt: ago(age), statusChangedAt: ago(working ? age : 60),
      createdBy: checks ? "" : "lead", createdByName: checks ? "" : "Ship CSV downloads", linkedPullRequests: links,
      status: working ? ThreadStatus.BUSY : ThreadStatus.IDLE, statusReason: working ? "working" : "finished",
    });
    const isWeb = id === "web";
    w.logs.seed(id, {
      prompt: isWeb ? "Add a Download CSV button. Send the selected date range to the export endpoint." : "Build the CSV endpoint for the activity page. Include every transaction in the selected date range.",
      command: isWeb ? "npm test -- Activity" : "go test ./export/...", output: "ok", minutesAgo: working ? .45 : isWeb ? 3 : 5,
      intro: isWeb ? "I’ll check the filters and pagination." : "I’ll check the existing activity query.", end: working ? "working" : "done",
      reply: working ? (isWeb ? "The button is in place beside the date filter. I’m checking that it sends the selected range, even when the table has several pages." : "I’ve added the export endpoint. I’m testing a range with 38 transactions to make sure the CSV includes both pages.")
        : isWeb ? "Added **Download CSV** beside the date filter. The table shows 25 transactions per page. The download uses the selected date range and ignores pagination.\n\n**8 tests passed.** I opened [activity-web #142](https://github.com/demo/activity-web/pull/142) for review."
        : "Added `GET /activity/export.csv`. The endpoint returns every transaction in the selected date range, even when the table spans multiple pages.\n\n**12 tests passed.** I opened [activity-api #86](https://github.com/demo/activity-api/pull/86) for review.",
    });
  }
  if (checks) {
    fix(w, scene);
    if (scene !== "pr") {
      const permission = scene === "request";
      const reply = "go test ./export/... -run TestDateRange";
      const status = permission ? ThreadStatus.NEEDS_ATTENTION : scene === "fixed" ? ThreadStatus.IDLE : ThreadStatus.BUSY;
      thread("dates", "Test date filters", api, 75, "", { createdAt: ago(240), status, statusReason: permission ? "permission: Bash " + reply : scene === "fixed" ? "finished" : "working" });
      w.logs.seed("dates", { prompt: "Verify the date filter includes purchases on the last day of the month.", intro: "I’ve added an API test for transactions at the end of the month.", command: "git diff", output: "", reply: scene === "fixed" ? "The date filter test passed." : reply, minutesAgo: 2, end: permission ? "permission" : scene === "fixed" ? "done" : "working" });
    }
  } else {
    thread("lead", "Ship CSV downloads", web, 0, branch, { linkedPullRequests: workers.flatMap(([id]) => w.thread(id).linkedPullRequests), projectIds: ws.members, workspaceId: ws.id, contextTokens: 48000, lastResultAt: ago(60), status: running ? ThreadStatus.BUSY : ThreadStatus.IDLE });
    team(w, scene);
  }
}

// Use the mock's own quote verification and event stream, with the tour's messages.
export function startSearch(w) {
  const search = w.searches;
  search.script = entry => {
    entry.steps = [{ query: "CSV export", index: 0, text: "Searching CSV export…", kind: AgentSearchStepKind.SEARCH, done: false }];
    search.changed(entry);
  };
  return () => {
    const entry = [...search.entries.values()].find(e => e.query === question);
    entry.steps[0].done = true;
    entry.steps.push({ query: "25 transactions", index: 1, text: "Searched 25 transactions", kind: AgentSearchStepKind.SEARCH, done: true });
    for (const [id, quote, why] of [
      ["web","The table shows 25 transactions per page.","How the web app paginates the activity table."],
      ["api","The endpoint returns every transaction in the selected date range","What the export endpoint includes."],
      ["lead","the CSV contained all 38 rows.","The result of testing both changes together."],
    ]) {
      const item = search.deps.items(id).find(i => i.payload.case === "assistantText" && i.payload.value.text.includes(quote));
      search.report(entry.id, id, item.id, quote, why);
      entry.steps.push({ index: entry.steps.length, kind: AgentSearchStepKind.READ, done: true, threadId: id, threadName: w.thread(id).name });
    }
    entry.answer = "**The CSV includes both pages.** The table shows 25 transactions at a time [1], but the export uses the full date range [2].\n\nIn the test, there were **25 rows on page one** and **13 on page two**. All 38 appeared in the download [3].";
    entry.createdAt = ago(4);
    search.changed(entry);
    search.finish(entry, SearchStatus.DONE, "");
  };
}
