package command

import (
	"regexp"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bridge"
	"github.com/alexwaumann/code-foundry/internal/pagelib"
)

// removedCall is a part of window.cf, window.cfView or @cf/view that is gone.
type removedCall struct {
	use           *regexp.Regexp
	name, instead string
}

// removedCalls are in the order they are told.
var removedCalls = []removedCall{
	{regexp.MustCompile(`\bcf\.(?:on|off)\s*\(`), "cf.on", "cf.watch(name, args, fn) follows a resource"},
	{regexp.MustCompile(`\bcfView\.on\s*\(`), "cfView.on", "cfView.watch(name, args, fn) follows a resource"},
	{regexp.MustCompile(`\buseEvent\b`), "useEvent", "useResource follows a resource"},
	{regexp.MustCompile(`\bprefetchPullRequest\b`), "prefetchPullRequest", `prefetch("pr.get", target), and call what it returns to end it`},
	{regexp.MustCompile(`\bcfView\.permissions\b`), "cfView.permissions", "a trusted page may use everything, so ask for nothing; cfView.workInBackground() keeps it working behind another tab"},
	{regexp.MustCompile(`\bcfView\.open\s*\(`), "cfView.open", `cfView.invoke("thread.open", { thread }) opens a thread, and cfView.invoke("terminal.new", { thread }) a terminal`},
	{regexp.MustCompile(`\bcredentials\??\.connect\s*\(`), "credentials.connect", `credentials.configure(key, { origin }) sets up both`},
	{regexp.MustCompile(`\bdialogs\??\.(?:register|open)\s*\(`), "cfView.dialogs", `cfView.invoke("dialog.show", { title, text, buttons }) asks a question in the app's dialog, and a form is a Dialog of the page's own (@cf/ui)`},
	{regexp.MustCompile(`\buseThreads?\b`), "useThreads", `useResource("thread.list", {}, { select }), and of one thread useResource("thread.list", { thread: [id] }, { select })`},
	{regexp.MustCompile(`\bparsePatch\b`), "parsePatch", `Diff draws a patch, and usePullRequestDiff gives a pull request's files`},
	{regexp.MustCompile(`\breadPullRequest(?:Diff|File)\b`), "readPullRequestDiff", `usePullRequestDiff in React; cfView.read("diff.get", …) and cfView.read("diff.file", …) elsewhere`},
	// The user dictates with the hold key into whatever field has the keyboard, a page's too, as a paste.
	{regexp.MustCompile(`\b(?:cfView|view)\??\.dictate\s*\(`), "cfView.dictate", `a page asks for no dictated text: its own field takes what the user dictates with the hold key as a paste`},
}

func init() {
	pageListChecks = append(pageListChecks, pageListCheck{WarnUnsupportedBridge, func(p page) []string { return p.unsupported }})
	pageListChecks = append(pageListChecks, pageListCheck{WarnUnversioned, func(p page) []string { return pagelib.Unversioned(p.text) }})
	pageListChecks = append(pageListChecks, pageListCheck{WarnRemovedCalls, func(p page) []string {
		var names []string
		for _, c := range removedCalls {
			if c.use.MatchString(p.text) {
				names = append(names, c.name+" ("+c.instead+")")
			}
		}
		return names
	}})
}

// OtherContract is what a page's document has of another contract than this Code Foundry's,
// as problems of a page check: the address or the marker of an earlier one it starts with, and
// each call that is gone (outdated), and the address of the script of one it does not have
// (unsupported). takesSelfContained: the page may be a self-contained one (page.TakesSelfContained);
// one that may not and starts as one is unsupported too.
func OtherContract(document string, takesSelfContained bool) []*v1.PageCheckProblem {
	var out []*v1.PageCheckProblem
	add := func(call, message string) {
		out = append(out, &v1.PageCheckProblem{Kind: "bridge", Call: call, Code: "outdated", Message: message, Count: 1})
	}
	p := pageOf(document)
	for _, address := range p.unsupported {
		out = append(out, &v1.PageCheckProblem{Kind: "bridge", Call: address, Code: "unsupported", Message: unsupportedBridge, Count: 1})
	}
	if p.earlier {
		add(bridge.OldPath, earlierBridge)
	}
	if p.self && !takesSelfContained {
		out = append(out, &v1.PageCheckProblem{Kind: "bridge", Call: "<!-- cf:artifact -->", Code: "unsupported", Message: refusedArtifact, Count: 1})
	} else if p.earlierSelf {
		add("<!-- cf:artifact -->", earlierArtifact)
	}
	for _, c := range removedCalls {
		if c.use.MatchString(document) {
			add(c.name, "it is gone: "+c.instead)
		}
	}
	return out
}
