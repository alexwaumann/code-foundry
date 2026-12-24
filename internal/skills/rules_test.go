package skills_test

import (
	"regexp"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/skills"
)

// rule is a rule of a skill that a real run broke before it was written down. The comment above
// it in rules says how. Everything else in a skill is free to change: wording belongs to the
// guide eval, which measures whether models still find their way, not to a test that freezes
// sentences.
//
// says and never are case-insensitive regexps over the text with line wraps folded and
// Markdown's backticks and stars removed. Assert the marker that carries the rule (a verb,
// a flag, a number, a word next to its "never"), so a rewrite that keeps the rule passes.
type rule struct {
	file        string
	description bool // the frontmatter's description, not the file
	says, never []string
}

const (
	entryFile    = skills.Entry + "/SKILL.md"
	themeRef     = skills.Entry + "/reference/making-a-theme.md"
	scopesRef    = skills.Entry + "/reference/scopes.md"
	helpFile     = skills.Help + "/SKILL.md"
	sourceRef    = skills.Help + "/reference/reading-the-source.md"
	orchFile     = skills.Orchestrate + "/SKILL.md"
	wakesFile    = skills.Orchestrate + "/reference/wakes.md"
	leadsFile    = skills.Orchestrate + "/reference/leads.md"
	patternsFile = skills.Orchestrate + "/reference/patterns.md"
	pagesFile    = skills.Pages + "/SKILL.md"
	reactRef     = skills.Pages + "/reference/react.md"
	emberFile    = skills.Ember + "/SKILL.md"
	messagesRef  = skills.Orchestrate + "/reference/messages.md"
)

var rules = []rule{
	// A lead told another lead something and got a confirmation nobody needed, which woke it
	// for nothing; a sender that needed an answer could not say so.
	{file: orchFile, says: []string{"--reply wanted", "--reply none", `reference/messages\.md`}},
	{file: messagesRef, says: []string{"--reply wanted", "--reply none", "do not poll",
		`does not\s+confirm or report back`, "answer once", `thread ask`, "archived or removed"}},
	{file: wakesFile, says: []string{`thread send --id <child> --reply wanted`, `--reply none`}},
	// Leads answered product questions only the user could answer. A worker's permission prompt
	// that its lead could not answer held the worker for good, and nothing told the user.
	{file: orchFile, says: []string{"thread pass-up", `reference/wakes\.md`}},
	{file: wakesFile, says: []string{`A worker's question is yours to answer\. Answer it when you know the answer or can infer\s+what the user wants\. Pass it up \(code-foundry thread pass-up <worker>\) only for a product\s+decision you are genuinely unsure of; then keep working\. A permission prompt: approve or deny\s+it yourself; if your answer is refused, or the call is not yours to make, pass it up`,
		`A prompt you end your turn without answering, the app\s+passes up for you`}},
	{file: emberFile, says: []string{`thread send --id <worker> --reply wanted`}},
	// Prompts that loaded no skill, and threads that acted like a terminal assistant.
	{file: entryFile, description: true,
		says: []string{"version", "model", "effort", "usage", "cost", "worktree", "file", "diff", "html", "chart", "theme", "preference", "remember", `\bprs?\b`}},
	{file: entryFile, says: []string{
		`never .{0,30}skill or command names`, "memory add", `thread usage`, `view\.open\.file`, `view\.open\.diff`, `pr\.open`,
		`pr\.create`, `project\.github\.publish`, "--focus", `\.html`, `threads\.default_worktree`, "/model"}},
	{file: helpFile, says: []string{
		// A "show me" is a tab beside the thread (it was "your own side panel"),
		// with no presence check and no notification.
		`a tab beside you`, "--focus", `view\.open\.file`, `view\.open\.diff`, `pr\.open`, `no notification\.post --toast`, `app\.status --json`,
		`daemon\.capabilities --group panel`, "no window shows",
		// Settings by the names the user sees, and nothing run before they say yes.
		"settings page label", "user says yes"}},
	// "show me what's running" listed the Mac's processes; a checklist came back as Markdown.
	{file: entryFile, description: true, says: []string{"what's running", "their work"}},
	{file: entryFile, says: []string{`never .{0,20}processes`, "to-do"}},
	{file: pagesFile, description: true,
		says: []string{"to-do", "tick off", "what's running", "what's going on", "their work", `not .{0,20}processes`}},
	// A refusal shown only in the console left a board empty; rows moved under the pointer;
	// a second click started a second thread.
	{file: pagesFile, says: []string{`r\.error`, `error.{0,2} where it happened`, "rows stay put", "key"}},
	// Reminders that died with the session.
	{file: entryFile, says: []string{"thread subscribe", "checks-passed", "--every", `never .{0,40}cron`, "--watch"}},
	{file: entryFile, description: true, says: []string{"reminder"}},
	{file: pagesFile, says: []string{"thread subscribe", "checks-passed", "--every", `never .{0,40}cron`, "--watch",
		// A verb's result and a resource's, read with different names (now one JSON); the gesture
		// window; duplicate cards.
		"same JSON", `data list <resource> --paths`, "5 seconds", "once per file"}},
	// Pages of `--yes` lines to copy, and an API key left in localStorage (in
	// trial page tasks): the page's own thread, its confirmations, its bulk actions, a password field.
	{file: pagesFile, says: []string{`promise\.all`, "on change, not input", "never pass force", `\{yes: true\}`, `id: cf\.thread\?\.id`, `"created-by": ""`, "password field"}},
	// localStorage does not outlive the app.
	{file: pagesFile, says: []string{`cf\.storage\(`, `localstorage.{0,40}cleared`}},
	// A model told the user to paste a key into the file by hand.
	{file: entryFile, says: []string{`never ask for it in chat`, `view\.open\.file.{0,60}--edit`}},
	{file: helpFile, says: []string{`view\.open\.file --edit`}},
	// Unthemed pages in the repo, and hand-posted cf:resize.
	{file: entryFile, says: []string{"code-foundry-pages skill first", `artifact\.attach`, `/cf/v1/theme\.css`, `/cf/v1/bridge\.js`, `view\.visual`}},
	{file: helpFile, says: []string{"code-foundry-pages skill", `artifact\.attach`, `/cf/v1/theme\.css`, `/cf/v1/bridge\.js`, `view\.visual`}},
	{file: pagesFile, says: []string{`/cf/v1/theme\.css`, `/cf/v1/bridge\.js`, `view\.visual`}},
	// What an artifact is, and that nobody has to link one.
	{file: entryFile, says: []string{`links itself`, `artifact\.list`}},
	{file: pagesFile, says: []string{`linked to every thread that attaches, edits or opens it`, `artifact\.list`, `a copy would be a second artifact`}},
	{file: skills.Pages + "/reference/examples.md", never: []string{"setinterval", "cf:resize"}},
	// Overlays and tooltips that broke in a card, arbitrary classes that did nothing.
	{file: reactRef, says: []string{"<toaster />", "min-h-112", `theme\.css\?scheme=light`}},
	// The theme fuzz: models missed the verbs, the floors, --replace and the scheme.
	{file: themeRef, says: []string{
		`body.{0,20}7:1`, `status.{0,20}4\.5:1`, `surface.{0,60}toward the text`, "contrast:", "--replace", `settings set appearance\.theme`,
		"never edit the themes folder", "theme list", `code-foundry-help/reference/themes\.md`}},
	// The removed tabs' questions: what changed is the branch, not the uncommitted work.
	{file: entryFile, description: true, says: []string{"worktree's changes or prs"}},
	{file: entryFile, says: []string{"commits since its base", "thread mcp", "linkedpullrequests", `thread list --created-by`}},
	// "Remember for this workspace" went to the app memory, then to the primary repo.
	{file: scopesRef, says: []string{"memory add", "thread checkouts", "primary checkout", `\.claude/skills/<name>/skill\.md`}},
	{file: entryFile, says: []string{`reference/making-a-theme\.md`}},
	{file: entryFile, says: []string{`reference/scopes\.md`}},
	{file: helpFile, says: []string{"workspace new", "workspace list", `\.claude/skills/<name>/skill\.md`}},
	{file: orchFile, says: []string{"thread checkouts", "--new-worktree", "--new-branch", "one worker per checkout", "--projects", "never a branch"}},
	// The store goes by what is remembered, not by the verb.
	{file: helpFile, description: true, says: []string{"standing preference"}},
	{file: helpFile, says: []string{"memory add", "memory list", "your own memory files", "each labelled"}},
	// A changed memory reaches open threads only after a restart.
	{file: helpFile, says: []string{"after a restart", "remove the old entry"}},
	// The source at the build's own revision, and the dev build's caveat.
	{file: helpFile, says: []string{"reading the source", "dev build", `docs/architecture\.md`}},
	{file: helpFile, says: []string{`reference/reading-the-source\.md`}},
	{file: sourceRef, says: []string{"never answer that from memory", `app\.status --json`, "dev build", `docs/architecture\.md`}},
	// Round 3: rules read late or not at all from a reference earned their inline place.
	{file: orchFile, says: []string{`git merge-tree --write-tree`, `git diff origin/<default> --stat`, "--descendants-of", "project branch delete"}},
	{file: orchFile, says: []string{"distinct anchor", `git add -a`, "one line", "from the child's wake"}},
	{file: wakesFile, says: []string{"without --wait"}},
	// A child's last message reaches its parent whole, with git's word on the branch.
	{file: orchFile, says: []string{"--notify-group", "do not feed each"}},
	{file: wakesFile, says: []string{"thread ask", "say nothing"}},
	// A --notify subscription ends with the finish's wake; a send renews it (no manual
	// subscribe), and the parent of a lead holds none on the lead's workers.
	{file: orchFile, says: []string{"until the wake that says it finished", "subscribes you again"}},
	{file: wakesFile, says: []string{"the last wake from that child", "the send subscribes you", "never subscribe or unsubscribe by hand"},
		never: []string{"fires again on its next settle"}},
	// A wanted reply from a lead's worker wakes its asker.
	{file: leadsFile, says: []string{"you are not its lead", `--reply wanted`}},
	{file: wakesFile, says: []string{"it said", "from the app, not the thread"}, never: []string{"report_stale", "said more"}},
	{file: orchFile, says: []string{"no closing report", "thread report blocked"}, never: []string{"after any later message", "report_stale"}},
	{file: emberFile, says: []string{"no closing report", "what git says"}, never: []string{"after any later message", "report_stale"}},
	{file: leadsFile, says: []string{"thread report progress"}},
	// A repo with no remote: committing is done, and blocked is only for work that cannot be
	// finished (children reported blocked for a push with no origin).
	{file: orchFile, says: []string{"when the repo has a remote", "with none, committing is done", "only if the work itself cannot be finished"},
		never: []string{"if it is blocked or failed"}},
	{file: patternsFile, says: []string{"with none, the commit is done", "never for a push or PR step"}},
	// Ember stopped loading the orchestrate skill each epoch: what it took from there lives here.
	{file: emberFile, says: []string{"distinct anchor", "only as many spots", `git add -a`, `git diff origin/<default> --stat`, "one line", "take it from its wake"}},
	// Prompts in double quotes ran their backticks in Ember's shell; the worker checklist.
	{file: emberFile, says: []string{
		"--prompt - <<'eof'", "never in double quotes", "--budget", `merge-tree --write-tree`, `"no text`, "--state cancelled", "thread unsubscribe",
		"project branch delete", "pr merge", "thread subscribe --at", `git -c <worktree> log origin/<branch>`, "--branch <branch>",
		"no new errors", "blocked, not done"},
		never: []string{`--prompt "`, "every caveat", `ember task edit <task id> --thread`}},
	// One-shot promises become follow-ups the user approves, not timers Ember sets by itself.
	{file: emberFile, says: []string{"reference/followups.md", "ember followup list", "ember followup propose", "only the user can approve"},
		never: []string{"remind me at 3.{0,20}timer"}},
	{file: skills.Ember + "/reference/followups.md", says: []string{
		"ember request messages", "ember request add", "requestId", "--item", "--changes", "--day tomorrow", "--exclude", "--move-to", "local clock", "alternatives",
		"every proposal needs", "never decide", "--revision", "--action deliver", "--action ask", "combined reply", "receipt"}},
	// Work is grouped under the request that asked for it, by its message and never by guess.
	{file: emberFile, says: []string{"ember request messages", "ember request add", "--request <id>", "reference/requests.md"}},
	{file: skills.Ember + "/reference/requests.md", says: []string{"ember request list", "ember request get", "ember request link", "--decision", "review task", "continue request", "review request", "separate instructions"}},
	// Questions about its own chat and memory need no worker.
	{file: emberFile, says: []string{"answer history and memory questions yourself", "ember recall"}},
	{file: skills.Ember + "/reference/requests.md", says: []string{"ember recall --around", "never silently link", "cf-task://", "ember memory edit", "ember memory remove", "ember chat ·", "paraphrases"}},
	// Steering a worker, its questions, the task loop.
	{file: emberFile, says: []string{
		"ember task add", "ember task start", "--notify", "--labels ember,<task id>", "never pass --model", "cf-task://", `reference/leads\.md`,
		"ember memory add", "ember task list", "skill tool", "never progress", "thread send --id <worker>", "thread respond --id <worker>"}},
	// Ember ran whole investigations itself: a question about code is a research task.
	{file: emberFile, says: []string{"never answer it yourself", "research task", `--new-worktree=false`, "touches nothing", "its findings", `no --branch`}},
	// Only a turn's last text shows, and edits only on an explicit ask.
	{file: emberFile, says: []string{"last text", "tells you to do yourself"}, never: []string{"you never edit files"}},
}

// foldForRules is what rules match against.
func foldForRules(s string) string {
	s = strings.NewReplacer("`", "", "**", "").Replace(s)
	return strings.Join(strings.Fields(s), " ")
}

func TestSkillRules(t *testing.T) {
	src := realSources(t)
	files, err := skills.Render(src)
	if err != nil {
		t.Fatal(err)
	}
	ember, err := skills.EmberFiles(src)
	if err != nil {
		t.Fatal(err)
	}
	for p, b := range ember {
		files[p] = b
	}
	for _, r := range rules {
		b, ok := files[r.file]
		if !ok {
			t.Errorf("a rule for %s: no such file", r.file)
			continue
		}
		text := string(b)
		where := r.file
		if r.description {
			text, _ = skillParts(t, r.file, b)
			where += "'s description"
		}
		text = foldForRules(text)
		for _, want := range r.says {
			if !regexp.MustCompile("(?i)" + want).MatchString(text) {
				t.Errorf("%s no longer says %q (a real run broke this rule: the comment above it says how)", where, want)
			}
		}
		for _, gone := range r.never {
			if regexp.MustCompile("(?i)" + gone).MatchString(text) {
				t.Errorf("%s says %q again (the comment above the rule says what went wrong)", where, gone)
			}
		}
	}
}
