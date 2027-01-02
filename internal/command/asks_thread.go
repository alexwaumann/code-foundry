package command

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/model"
	"github.com/alexwaumann/code-foundry/internal/store/request"
)

// Claude's permission mode decides what a thread does without the user. A thread that starts
// another one, or changes one, with a looser mode than its own would get past its own: a
// supervised thread could have an auto one do what it would have been asked about. So a
// sandboxed thread's call that ends with a looser mode than the caller's asks, also when the
// looser mode is the default that the call leaves in place. The same mode, or a stricter one,
// asks nothing. A page counts with its thread's mode, and a thread that cannot be read as
// supervised, as a thread that nobody knows counts as sandboxed. A page of no thread has no mode
// to be looser than, and asks nothing for one: no thread is behind it.

// permissionWords are a mode's name in the composer, what it asks the user before (as the
// caller's own), and what it lets run (as the looser one).
var permissionWords = map[v1.PermissionMode]struct{ name, asks, lets string }{
	v1.PermissionMode_PERMISSION_MODE_SUPERVISED:   {name: "Supervised", asks: "edits and commands"},
	v1.PermissionMode_PERMISSION_MODE_ACCEPT_EDITS: {name: "Accept Edits", asks: "commands", lets: "edits run without asking"},
	v1.PermissionMode_PERMISSION_MODE_AUTO:         {name: "Auto", lets: "Claude decides what runs and what asks"},
}

// orAuto is mode, or auto for none: a thread without one runs as auto.
func orAuto(mode v1.PermissionMode) v1.PermissionMode {
	if mode == v1.PermissionMode_PERMISSION_MODE_UNSPECIFIED {
		return v1.PermissionMode_PERMISSION_MODE_AUTO
	}
	return mode
}

// callerMode is the permission mode of the thread that calls: a page's thread for a page.
func callerMode(ctx context.Context, b ThreadBackend, c Context) v1.PermissionMode {
	t, err := b.Get(ctx, c.CallerThreadID, false)
	if err != nil {
		return v1.PermissionMode_PERMISSION_MODE_SUPERVISED
	}
	return orAuto(t.GetPermissionMode())
}

// looserAsk is the question before a call that leaves a thread in mode, nil when mode is not
// looser than the caller's own. A caller of no thread, such as a page that no thread has, is held
// to the mode that a new thread gets: auto, since no setting changes it, so nothing asks it yet.
// what starts the title ("Start a thread"); the call is held whole.
func looserAsk(ctx context.Context, b ThreadBackend, c Context, a Args, mode v1.PermissionMode, command, what, allow string) *request.Ask {
	own, who := orAuto(v1.PermissionMode_PERMISSION_MODE_UNSPECIFIED), "A new thread is in "
	if c.CallerThreadID != "" {
		own, who = callerMode(ctx, b, c), "This thread is in "
		if c.Origin == OriginPage {
			who = "The thread of this page is in "
		}
	}
	if orAuto(mode) <= own { // the modes go from the strictest up
		return nil
	}
	in, to := permissionWords[own], permissionWords[orAuto(mode)]
	call := heldCall(a)
	call["permission"] = threadPermissionName(orAuto(mode))
	return &request.Ask{
		Title: what + " in " + to.name + "?", Summary: what + " in " + to.name,
		Note:  who + in.name + ", which asks before " + in.asks + ". In " + to.name + ", " + to.lets + ".",
		Allow: allow, Deny: denyLabel,
		Call: &request.Call{Command: command, Args: call},
	}
}

// editedAlso is what a thread.edit that asks changes beside the permission mode, with the
// values: the yes carries all of it out.
func editedAlso(a Args) []string {
	var out []string
	if a.Given("model") {
		out = append(out, "sets its model to "+model.Label(a.String("model")))
	}
	if a.Given("effort") {
		out = append(out, "sets its reasoning to "+model.EffortLabel(a.String("effort")))
	}
	if a.Given("budget") {
		if v := strings.TrimPrefix(a.String("budget"), "$"); v == "" || strings.Trim(v, "0.") == "" {
			out = append(out, "removes its budget")
		} else {
			out = append(out, "sets its budget to $"+v)
		}
	}
	if v := splitList(a.String("remove-label")); len(v) > 0 {
		out = append(out, "removes the labels "+strings.Join(v, ", "))
	}
	if v := splitList(a.String("add-label")); len(v) > 0 {
		out = append(out, "adds the labels "+strings.Join(v, ", "))
	}
	if a.Given("workspace") {
		if w := a.String("workspace"); w == noWorkspace || w == "" {
			out = append(out, "takes it out of its workspace")
		} else {
			out = append(out, "puts it in the workspace "+w)
		}
	}
	return out
}

// threadPermissionName is mode as thread.new and thread.edit take it.
func threadPermissionName(mode v1.PermissionMode) string {
	for name, m := range threadPermissionModes {
		if m == mode {
			return name
		}
	}
	return ""
}

// newThreadAsk is thread.new's question. Its card shows all that the yes starts: the first
// message in the box, as it is; where the thread runs, the model and reasoning that the call
// names, the files it attaches and the rest that the call gives, in the note. Each value it
// prints of the call is one that the user can read all of (shown); what it looks up, such as a
// thread's name, has any character they would not see written out (legible).
func newThreadAsk(b ThreadBackend, projectName func(context.Context) func(string) string) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, c Context, a Args) (*request.Ask, error) {
		ask := looserAsk(ctx, b, c, a, threadPermissionModes[a.String("permission")], "thread.new", "Start a thread", "Start thread")
		if ask == nil {
			return nil, nil
		}
		if err := shownArgs(a, newThreadShown...); err != nil {
			return nil, err
		}
		name := projectName(ctx)
		where, err := newThreadPlace(ctx, b, func(id string) string { return legible(name(id)) }, c, a)
		if err != nil {
			return nil, err
		}
		details, err := newThreadDetails(ctx, b, c, a)
		if err != nil {
			return nil, err
		}
		ask.Text = a.String("prompt")
		ask.Note = sentences(ask.Note, where, details)
		return ask, nil
	}
}

// newThreadShown are thread.new's arguments that its card prints as the call gives them.
var newThreadShown = []string{"prompt", "name", "brief", "labels", "budget", "project", "projects", "worktree", "workspace",
	"like", "branch", "base", "created-by", "notify-group", attachmentsArg.Name}

// newThreadPlace is where thread.new's thread runs, as its card says it: each place that the
// call names (a folder, a project, the projects, a workspace and its instructions, another
// thread to run like), and a new worktree. A thread that cannot be read refuses the call.
func newThreadPlace(ctx context.Context, b ThreadBackend, name func(string) string, c Context, a Args) (string, error) {
	if a.Bool("no-project") {
		return "It runs in your home folder, with no project.", nil
	}
	project, worktree, ws, like := a.String("project"), a.Path("worktree"), a.String("workspace"), a.String("like")
	if like != "" {
		// As thread.new's Run: like copies the thread's placement, and a project or worktree
		// that the window's context filled in is no choice of another.
		if !a.Given("project") {
			project = ""
		}
		if !a.Given("worktree") {
			worktree = ""
		}
	}
	projects := projectList(name, projectRefs(a.String("projects")))
	inFolder := project == workspaceWord && ws != "" && name(project) == project
	var where []string
	if worktree != "" {
		where = append(where, "in "+tildePath(worktree))
	}
	switch {
	case inFolder:
		where = append(where, "in the folder of the workspace "+ws)
	case project != "" && worktree != "":
		where = append(where, "of the project "+projectList(name, []string{project})[0])
	case project != "":
		where = append(where, "in "+projectList(name, []string{project})[0])
	}
	switch {
	case len(projects) > 0 && len(where) == 0:
		where = append(where, "in "+andList(projects))
	case len(projects) > 0:
		where = append(where, "with the projects "+andList(projects))
	}
	if ws != "" {
		what := "its projects and instructions"
		if len(projects) > 0 {
			what = "its instructions"
		}
		where = append(where, "in the workspace "+ws+", with "+what)
	}
	if like != "" {
		t, err := b.Get(ctx, like, false)
		if err != nil {
			return "", unworkable("the thread it is like", err)
		}
		other, folder := legible(threadNameOrID(t)), legible(tildePath(t.GetWorktreePath()))
		if len(where) == 0 {
			where = append(where, "where the thread "+other+" runs, in "+folder+" with its projects")
		} else {
			where = append(where, "like the thread "+other+" (in "+folder+", with its projects)")
		}
	}
	if len(where) == 0 {
		if c.ActiveThreadID == "" || a.Blank("created-by") {
			return "", nil // the call says what is missing
		}
		t, err := b.Get(ctx, c.ActiveThreadID, false)
		if err != nil {
			return "", unworkable("the thread it would run like", err)
		}
		if len(t.GetProjectIds()) == 0 && t.GetProjectId() == "" && t.GetWorkspaceId() == "" {
			return "It runs in your home folder, with no project, as this thread does.", nil
		}
		where = append(where, "where this thread runs, in "+legible(tildePath(t.GetWorktreePath())))
	}
	return "It runs " + strings.Join(where, ", ") + newWorktree(a) + ".", nil
}

// workspaceWord is thread.new's project that runs a thread in its workspace's folder.
const workspaceWord = "workspace"

// projectList is refs as a card names them: each project by its name, a path from home, and
// the base that it starts from. One that is there twice is named once.
func projectList(name func(string) string, refs []string) []string {
	var out []string
	for _, ref := range refs {
		ref, base, _ := strings.Cut(ref, ":")
		if ref == "" {
			continue
		}
		n := name(ref)
		if n == ref {
			n = tildePath(ref) // a path, or a project the registry does not name
		}
		if base != "" {
			n += " (from " + base + ")"
		}
		if !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	return out
}

// newWorktree is what thread.new's call says of the thread's checkouts: a new worktree, its
// branch and what it starts from, or each project's own checkout. "" when it says nothing.
func newWorktree(a Args) string {
	if !a.Bool("new-worktree") && !a.Bool("new-branch") {
		if a.Given("new-worktree") {
			return ", in each project's own checkout"
		}
		return ""
	}
	out := ", in a new worktree on a new branch"
	if br := a.String("branch"); br != "" {
		out = ", in a new worktree on the branch " + br
	}
	base := a.String("base")
	switch a.String(baseFromOriginArg.Name) {
	case "yes":
		out += " from origin's copy of " + cmp.Or(base, "the default branch") + ", fetched first"
	case "no":
		out += " from " + cmp.Or(base, "the default branch") + " as it is here, not fetched"
	default:
		if base != "" {
			out += " from " + base
		}
	}
	return out
}

// newThreadDetails is the rest of what thread.new's yes starts the thread with, that the call
// gives: the model and reasoning, its files, name, brief, labels, budget, the thread noted as
// its creator and when it is woken. A creator that cannot be read refuses the call.
func newThreadDetails(ctx context.Context, b ThreadBackend, c Context, a Args) (string, error) {
	var out []string
	var runs []string
	if a.Given("model") {
		runs = append(runs, "the model "+model.Label(a.String("model")))
	}
	if a.Given("effort") {
		runs = append(runs, "reasoning "+model.EffortLabel(a.String("effort")))
	}
	if len(runs) > 0 {
		out = append(out, "It runs with "+andList(runs)+".")
	}
	if files := a.String(attachmentsArg.Name); files != "" {
		var names []string
		for f := range strings.SplitSeq(files, "\n") {
			names = append(names, tildePath(f))
		}
		out = append(out, "Attached: "+strings.Join(names, ", ")+".")
	}
	if v := a.String("name"); v != "" {
		out = append(out, "Its name: "+v+".")
	}
	if v := a.String("brief"); v != "" {
		out = append(out, "Its brief: "+v)
	}
	if v := splitList(a.String("labels")); len(v) > 0 {
		out = append(out, "Labels: "+strings.Join(v, ", ")+".")
	}
	if v := a.String("budget"); v != "" {
		out = append(out, "Budget: $"+strings.TrimPrefix(v, "$")+".")
	}
	// The creator is the thread that calls, unless the call names another or none.
	woken := "the thread that starts it"
	switch by := a.String("created-by"); {
	case a.Blank("created-by"):
		out = append(out, "No thread is noted as its creator.")
	case by != "" && by != callersThread(c):
		t, err := b.Get(ctx, by, false)
		if err != nil {
			return "", unworkable("the thread noted as its creator", err)
		}
		woken = "the thread " + legible(threadNameOrID(t))
		out = append(out, "It is noted as created by "+woken+", and goes under it.")
	}
	switch {
	case a.String("notify-group") != "":
		out = append(out, "It wakes "+woken+" when the group "+a.String("notify-group")+" settles.")
	case a.Bool("notify-repeat"):
		out = append(out, "It wakes "+woken+" each time it settles.")
	case a.Bool("notify"):
		out = append(out, "It wakes "+woken+" when it settles.")
	}
	return strings.Join(out, " "), nil
}

// legible is s, which a card shows and the call did not give (a thread's name, a project's,
// a folder), with each character that the user would not see written as its code point: what
// they read is then all that is there.
func legible(s string) string {
	if !strings.ContainsFunc(s, hidden) {
		return s
	}
	var sb strings.Builder
	for _, r := range s {
		if hidden(r) {
			fmt.Fprintf(&sb, "<%U>", r)
		} else {
			sb.WriteRune(r)
		}
	}
	return sb.String()
}

// legibles is legible of each of ss.
func legibles(ss []string) []string {
	out := make([]string, len(ss))
	for i, s := range ss {
		out[i] = legible(s)
	}
	return out
}

// editThreadAsk is thread.edit's question, before a call that changes the permission mode. The
// rest of the call waits with it, since a call changes all that it names or nothing.
func editThreadAsk(b ThreadBackend) func(context.Context, Context, Args) (*request.Ask, error) {
	return func(ctx context.Context, c Context, a Args) (*request.Ask, error) {
		if !a.Has("permission") {
			return nil, nil
		}
		t, err := b.Get(ctx, a.String("thread"), false)
		if err != nil {
			return nil, unworkable("the thread", err)
		}
		mode := threadPermissionModes[a.String("permission")]
		if orAuto(t.GetPermissionMode()) == mode {
			return nil, nil // it changes nothing
		}
		what := "Put this thread"
		if t.GetId() != c.CallerThreadID {
			what = "Put the thread " + legible(threadNameOrID(t))
		}
		ask := looserAsk(ctx, b, c, a, mode, "thread.edit", what, "Change permissions")
		if ask == nil {
			return nil, nil
		}
		ask.Call.Args["thread"] = t.GetId()
		if err := shownArgs(a, "add-label", "remove-label", "workspace", "budget"); err != nil {
			return nil, err
		}
		if rest := editedAlso(a); len(rest) > 0 {
			ask.Note += " The same call also " + andList(rest) + "."
		}
		return ask, nil
	}
}
