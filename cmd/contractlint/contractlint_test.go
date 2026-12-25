package main

import (
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/pluginproto"
	"github.com/alexwaumann/code-foundry/internal/store/settings"
	"github.com/alexwaumann/code-foundry/pluginsdk"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// filterArgs are a list's, each with one meaning.
type filterArgs struct {
	Archived pageapi.Inclusion `json:"archived,omitempty" doc:"Archived ones are left out otherwise."`
	Pinned   *bool             `json:"pinned,omitempty" doc:"true: only the pinned ones. false: only the others."`
	Labels   []string          `json:"labels,omitempty" doc:"Only those that have all of these."`
	All      bool              `json:"all,omitempty" doc:"Also the archived ones."`
}

type filterArgsWrong struct {
	Archived  bool   `json:"archived,omitempty" doc:"Also the archived ones."`
	OnlyOwned bool   `json:"onlyOwned,omitempty"`
	Pinned    bool   `json:"pinned,omitempty" doc:"Only the pinned ones."`
	Labels    string `json:"labels,omitempty" doc:"Labels separated by commas."`
}

// cards is a list.
type cards struct {
	Items []string `json:"items"`
	More  bool     `json:"more"`
}

type phase string

func (phase) Values() []string { return []string{"queued", "running", "done", "failed", "needs-auth"} }

type oldPhase string

func (oldPhase) Values() []string {
	return []string{"OLD_PHASE_UNSPECIFIED", "OLD_PHASE_IN_PROGRESS", "OLD_PHASE_ERROR", "OLD_PHASE_STOPPED", "OLD_PHASE_TOO_LONG"}
}

type oneValue string

func (oneValue) Values() []string { return []string{"ONE_VALUE_REVIEW"} }

type spelledWrong string

func (spelledWrong) Values() []string {
	return []string{"canceled", "tooLong", "built_in", "unknown", "pull-request", "warn"}
}

// level has an error that is no failure: nothing of it runs.
type level string

func (level) Values() []string { return []string{"info", "error"} }

// CheckStatus is in gitHubs.
type CheckStatus string

func (CheckStatus) Values() []string { return []string{"IN_PROGRESS", "completed", "unknown"} }

type ThreadReportStatus string

func (ThreadReportStatus) Values() []string { return []string{"failed", "finished"} }

type method string

func (method) Values() []string { return []string{"merge", "squash"} }

type methodAllowed string

func (methodAllowed) Values() []string {
	return []string{"METHOD_UNSPECIFIED", "METHOD_SQUASH", "METHOD_MERGE"}
}

type stepState string

func (stepState) Values() []string { return []string{"running", "done"} }

type jobState string

func (jobState) Values() []string { return []string{"done", "running"} }

type target struct {
	Repo   string `json:"repo"`
	Number int32  `json:"number"`
}

type person struct {
	Login string `json:"login"`
	Bot   bool   `json:"bot"`
}

type good struct {
	ID        string    `json:"id"`
	ProjectID string    `json:"projectId"`
	Author    person    `json:"author"`
	Phase     phase     `json:"phase"`
	Labels    []string  `json:"labels"`
	Contents  []byte    `json:"contents,omitempty"`
	Mime      string    `json:"mime"`
	Revision  int       `json:"revision"`
	Etag      string    `json:"etag"`
	Note      string    `json:"note" doc:"What it is, in a word or two. Such as blue or green."`
	StartedAt time.Time `json:"startedAt,omitzero"`
	EndedAt   time.Time `json:"endedAt,omitzero"`
	FetchedAt time.Time `json:"fetchedAt,omitzero"`
	Error     string    `json:"error,omitempty"`
}

type goodPage struct {
	Items []good `json:"items"`
	More  bool   `json:"more"`
	Total int    `json:"total,omitempty"`
}

type result struct {
	Done bool `json:"done"`
}

type GetThingResponse struct {
	Done bool `json:"done"`
}

func read[A, R any](name string) func(*loader) {
	return func(l *loader) { l.operation(pageapi.NewRead[A, R](name, pageapi.AnyPage).Operation) }
}

func enums[T pageapi.Enum](l *loader) { l.typ(reflect.TypeFor[T](), false) }

func verbOf(name string, json reflect.Type, args ...command.ArgSpec) func(*loader) {
	return func(l *loader) { l.command(command.Command{Name: name, JSON: json, Args: args}) }
}

func readOf(name string, json reflect.Type) func(*loader) {
	return func(l *loader) { l.command(command.Command{Name: name, JSON: json, ReadOnly: true}) }
}

func TestRules(t *testing.T) {
	number := command.ArgSpec{Name: "number", Type: command.Int, Required: true}
	for name, tc := range map[string]struct {
		declare []func(*loader)
		want    []string
	}{
		"right": {declare: []func(*loader){
			read[target, goodPage]("thing.list"),
			verbOf("thing.list", reflect.TypeFor[goodPage](), command.ArgSpec{Name: "repo", Type: command.String, Required: true}, number,
				command.ArgSpec{Name: "follow", Type: command.Bool, CLIOnly: true}),
			verbOf("thing.open", command.NoJSON, command.ArgSpec{Name: "model", Type: command.Enum, Enum: []string{"opus[1m]"}}),
		}},
		"a wire enum": {declare: []func(*loader){enums[oldPhase], enums[oneValue]}, want: []string{
			`oldPhase has the value "OLD_PHASE_ERROR"; write "failed" (value-spelling)`,
			`oldPhase has the value "OLD_PHASE_IN_PROGRESS"; write "running" (value-spelling)`,
			`oldPhase has the value "OLD_PHASE_STOPPED"; write "stopped" (value-spelling)`,
			`oldPhase has the value "OLD_PHASE_TOO_LONG"; write "too-long" (value-spelling)`,
			`oldPhase has the value "OLD_PHASE_UNSPECIFIED" for none; leave the field out instead (value-unset)`,
			`oneValue has the value "ONE_VALUE_REVIEW"; write "review" (value-spelling)`,
		}},
		"values": {declare: []func(*loader){
			enums[spelledWrong], enums[level], enums[CheckStatus],
			verbOf("thing.wait", command.NoJSON, command.ArgSpec{Name: "until", Type: command.Enum, Enum: []string{"finished", "checks_done"}}),
		}, want: []string{
			`CheckStatus has the value "IN_PROGRESS"; write "in-progress" (value-spelling)`,
			`spelledWrong has the value "built_in"; write "built-in" (value-spelling)`,
			`spelledWrong has the value "canceled"; the contract's word is "cancelled" (value-word)`,
			`spelledWrong has the value "pull-request"; the contract's word is "pr" (value-word)`,
			`spelledWrong has the value "tooLong"; write "too-long" (value-spelling)`,
			`spelledWrong has the value "unknown" for none; leave the field out instead (value-unset)`,
			`spelledWrong has the value "warn"; the contract's word is "warning" (value-word)`,
			`thing.wait --until has the value "checks_done"; write "checks-done" (value-spelling)`,
			`thing.wait --until has the value "finished"; the contract's word is "done" (value-word)`,
		}},
		"a word that a set keeps": {declare: []func(*loader){
			enums[ThreadReportStatus],
			verbOf("thread.subscribe", command.NoJSON, command.ArgSpec{Name: "until", Type: command.Enum, Enum: []string{"finished", "failed", "canceled"}}),
		}, want: []string{
			`thread.subscribe --until has the value "canceled"; the contract's word is "cancelled" (value-word)`,
		}},
		"twins": {declare: []func(*loader){enums[methodAllowed], enums[method], enums[stepState], enums[jobState]}, want: []string{
			`methodAllowed has the same values as method; use one type for both (value-twin)`,
			`methodAllowed has the value "METHOD_MERGE"; write "merge" (value-spelling)`,
			`methodAllowed has the value "METHOD_SQUASH"; write "squash" (value-spelling)`,
			`methodAllowed has the value "METHOD_UNSPECIFIED" for none; leave the field out instead (value-unset)`,
		}},
		"arguments": {declare: []func(*loader){read[args, result]("thing.get")}, want: []string{
			`args: projectId is the wrong name; write project, since an argument is named for what it names; only a result has its id (name-id)`,
			`args: repoSlug is the wrong name; write repo, since a repository is named repo everywhere (name-slug)`,
			`args: threadIds is the wrong name; write threads, since an argument is named for what it names; only a result has its id (name-id)`,
		}},
		"names": {declare: []func(*loader){read[pageapi.None, names]("thing.get")}, want: []string{
			`names: at does not say what happened then; write createdAt, or name what it was like archivedAt (name-at)`,
			`names: authorIsBot is the wrong name; write authorBot, since a yes/no name needs no is (name-is)`,
			`names: baseRevision is the wrong name; write baseEtag, since a token that is only compared is an etag; a revision is a number (name-etag)`,
			`names: data is the wrong name; write contents, since bytes are contents, with mime beside them (name-bytes)`,
			`names: finishedAt is the wrong name; write endedAt, since a time ends in At, and what ran has startedAt and endedAt (name-time)`,
			`names: headRepoSlug is the wrong name; write headRepo, since a repository is named repo everywhere (name-slug)`,
			`names: inputCut is the wrong name; write inputTruncated, since what is not whole is truncated everywhere (name-truncated)`,
			`names: isError is the wrong name; a yes/no name needs no is (name-is)`,
			`names: lastError is the wrong name; write error, since what was fetched has fetchedAt, refreshing and error (name-error)`,
			`names: lastStatus says how far something is; write lastState (name-status)`,
			`names: lastUpdated is the wrong name; a time ends in At, and what ran has startedAt and endedAt (name-time)`,
			`names: level is a text whose doc lists its values; declare a type with them (value-in-doc)`,
			`names: mimeType is the wrong name; write mime, since bytes are contents, with mime beside them (name-bytes)`,
			`names: size is a number written as text; make it a number, or an etag if it is only compared (number-as-text)`,
			`names: status says how far something is; write state (name-status)`,
			`names: the field "Untagged" is not spelled like the others; write "untagged" (name-spelling)`,
		}},
		"a type and an operation": {declare: []func(*loader){read[pageapi.None, GetThingResponse]("thing.getIt")}, want: []string{
			`GetThingResponse is named for the call that gives it; name it for what it is, like PullRequest (type-name)`,
			`the operation "thing.getIt" is not words separated by dots; write it like thread.pr.link (operation-name)`,
		}},
		"paged right": {declare: []func(*loader){
			read[afterArgs, listPage]("thing.list"), read[afterArgs, nestedPage]("thing.closed"), read[offsetArgs, textPart]("thing.read"),
			read[beforeArgs, textBack]("thing.output"), read[pageapi.None, goodPage]("thing.search"),
			verbOf("thing.wait", reflect.TypeFor[result](), command.ArgSpec{Name: "after", Type: command.String}),
		}},
		"paged another way": {declare: []func(*loader){
			read[pageapi.None, listPage]("thing.list"), read[pageapi.None, nestedPage]("thing.closed"), read[afterArgs, goodPage]("thing.search"),
			read[offsetArgs, goodPage]("thing.browse"), read[offsetArgs, textEnd]("thing.read"), read[partArgs, textPart]("thing.diff"),
			read[pageapi.None, textBack]("thing.output"), read[cursorArgs, listPage]("thing.log"), read[afterArgs, numberedPage]("thing.history"),
			verbOf("thing.print", reflect.TypeFor[goodPage](), command.ArgSpec{Name: "last", Type: command.Int}),
		}, want: []string{
			`thing.browse reads main.goodPage, and so does thing.search; give the two one name, or make one of them an argument of the other (read-twin)`,
			`thing.browse takes offset for a list, which can change between two pages; take after, and give next (paging)`,
			`thing.closed gives next and does not take it back; add after, a text (paging)`,
			`thing.diff gives next and does not take it back; add offset, a number (paging)`,
			`thing.diff takes part, which is another way to page; a list goes on with after, and one text or file with offset (paging)`,
			`thing.history gives next as a number, and a list's is a text; a place in a list moves when the list changes (paging)`,
			`thing.list gives next and does not take it back; add after, a text (paging)`,
			`thing.log gives next and does not take it back; add after, a text (paging)`,
			`thing.log reads main.listPage, and so does thing.list; give the two one name, or make one of them an argument of the other (read-twin)`,
			`thing.log takes cursor, which is another way to page; a list goes on with after, and one text or file with offset (paging)`,
			`thing.output gives before and does not take it back; add before, a number (paging)`,
			`thing.print takes last, which is another way to page; a list goes on with after, and one text or file with offset (paging)`,
			`thing.read takes offset and does not give the next one; add next, left out at the end (paging)`,
			`thing.search takes after and does not give the next one; add next, left out at the end (paging)`,
		}},
		"lists": {declare: []func(*loader){
			read[pageapi.None, cut]("thing.get"), read[pageapi.None, silent]("thing.search"), read[pageapi.None, counted]("thing.match"), read[afterArgs, paged]("thing.list"), read[pageapi.None, part]("thing.read"), read[pageapi.None, textBesideList]("thing.ask"),
			read[bothArgs, bothWays]("thing.log"), read[bothArgs, bothWaysWrong]("thing.history"),
		}, want: []string{
			`bothWaysWrong is read both ways, and its before and after say where there are more; leave out more and next (list-items)`,
			`bothWaysWrong: the list entries can be cut short; name it items (list-items)`,
			`counted: the list lines ends at some number and does not say when it did; give it as {items, more, total} (list-cut)`,
			`cut: checksTruncated is another word for more; give the list as {items, more, total} (list-cut)`,
			`cut: mineTotal is another word for total; give the list as {items, more, total} (list-cut)`,
			`cut: the list labels is left out when it is empty; take omitempty away and give [] instead (list-absent)`,
			`paged does not say whether there are more; add more beside its list (list-items)`,
			`paged: the list threads can be cut short; name it items (list-items)`,
			`silent: the list repositories ends at some number and does not say when it did; give it as {items, more, total} (list-cut)`,
			`the result of thing.search is a list in repositories; give it in items (list-named)`,
		}},
		"filters and flags right": {declare: []func(*loader){
			read[filterArgs, cards]("thing.list"),
			verbOf("thing.new", command.NoJSON, command.ArgSpec{Name: "project", Type: command.String}, command.ArgSpec{Name: "no-project", Type: command.Bool}),
			verbOf("thing.pick", command.NoJSON, command.ArgSpec{Name: "projects", Type: command.String, Repeatable: true}, command.ArgSpec{Name: "no-project", Type: command.Bool}),
			verbOf("thing.remove", command.NoJSON, command.ArgSpec{Name: "branch", Type: command.Bool, Description: "Also delete its branch"}),
			verbOf("thing.find", reflect.TypeFor[cards](), command.ArgSpec{Name: "all", Type: command.Bool, Description: "Include everything"}),
		}},
		"filters and flags wrong": {declare: []func(*loader){
			read[filterArgsWrong, cards]("thing.list"),
			verbOf("thing.new", command.NoJSON, command.ArgSpec{Name: "no-clone", Type: command.Bool}, command.ArgSpec{Name: "off", Type: command.Bool}),
			verbOf("thing.mark", command.NoJSON, command.ArgSpec{Name: "patterns", Type: command.String, Description: "The patterns with commas between them, or none"},
				command.ArgSpec{Name: "add", Type: command.String, Positional: true, Description: "Comma-separated labels to add"},
				command.ArgSpec{Name: "remove", Type: command.String, Description: "Comma-separated labels to remove"}),
		}, want: []string{
			`thing.list: archived adds what the list leaves out, and true reads as only those; give it include and only (filter)`,
			`thing.list: labels is several in one text; make it a list (filter)`,
			`thing.list: onlyOwned is a filter of its own for only; give owned include and only (filter)`,
			`thing.list: pinned does not say what false does; let true keep those that are and false the others, and say both (filter)`,
			`thing.mark: --patterns has a word for the empty list; set AllowEmpty, so that "" is it (empty-word)`,
			`thing.mark: --remove is several in one text; make it Repeatable (filter)`,
			`thing.new: --no-clone is a yes/no named for its no; name it --clone, whose false says this (flag-negative)`,
			`thing.new: --off is a yes/no named for its no; name the yes, whose false says this (flag-negative)`,
		}},
		"a command and its operation": {declare: []func(*loader){
			read[commandArgs, result]("thing.get"),
			verbOf("thing.get", reflect.TypeFor[person](),
				command.ArgSpec{Name: "repo-slug", Type: command.String}, // one problem, not also a missing --repo
				// Several on the command line, the one a page names.
				command.ArgSpec{Name: "thread", Type: command.String, Context: command.ContextThread, IDList: true},
				command.ArgSpec{Name: "head-sha", Type: command.Bool, Required: true},
				command.ArgSpec{Name: "method", Type: command.Enum, Enum: []string{"merge"}},
				command.ArgSpec{Name: "limit", Type: command.Int, Default: "20"},
				command.ArgSpec{Name: "all", Type: command.Bool},
				command.ArgSpec{Name: "quote-file", Type: command.String},
				command.ArgSpec{Name: "quote-line", Type: command.String}),
		}, want: []string{
			`commandArgs: threadId is the wrong name; write thread, since an argument is named for what it names; only a result has its id (name-id)`,
			`the --json of thing.get is main.person, and the page operation of that name gives main.result; give that (command-result)`,
			`thing.get has --all, which the page operation of that name does not take; add it there, or set CLIOnly (command-args)`,
			`thing.get has --quote-line, which the page operation of that name does not take; add it there, or set CLIOnly (command-args)`,
			`thing.get has no --number, which the page operation of that name takes; add it (command-args)`,
			`thing.get has no --quote-lines, which the page operation of that name takes; add it (command-args)`,
			`thing.get: --head-sha is a bool, and the page operation's a text; make them the same (command-args)`,
			`thing.get: --limit has the default "20", and the doc of the page operation's says "50"; make them the same (command-args)`,
			`thing.get: --method has other values than the page operation's; make them the same (command-args)`,
			`thing.get: --repo can be left out, and the page operation's cannot; make them the same (command-args)`,
			`thing.get: --repo-slug is the wrong name; write --repo, since a repository is named repo everywhere (name-slug)`,
		}},
		"one read under two names": {declare: []func(*loader){
			read[pageapi.None, result]("thing.get"), read[pageapi.None, result]("part.get"), read[pageapi.None, pageapi.None]("thing.none"), read[pageapi.None, pageapi.None]("part.none"),
			readOf("thing.get", reflect.TypeFor[result]()), readOf("thing.view", reflect.TypeFor[*result]()), readOf("person.show", reflect.TypeFor[person]()),
			verbOf("thing.make", reflect.TypeFor[result]()), verbOf("thing.show", reflect.TypeFor[person]()),
		}, want: []string{
			`part.get reads main.result, and so does thing.get; give the two one name, or make one of them an argument of the other (read-twin)`,
			`person.show only reads; name it person.list, with the thing for one of them, since what shows takes somebody somewhere (read-show)`,
			`thing.view reads main.result, and so does thing.get; give the two one name, or make one of them an argument of the other (read-twin)`,
		}},
		"a command's JSON": {declare: []func(*loader){
			verbOf("thing.a", nil),
			verbOf("thing.b", reflect.TypeFor[*v1.Thread]()),
			verbOf("thing.c", reflect.TypeFor[struct{ Thread *v1.Thread }]()),
			verbOf("thing.d", reflect.TypeFor[map[string]any]()),
			verbOf("thing.e", reflect.TypeFor[wrongResult]()),
			verbOf("thing.f", reflect.TypeFor[[]person]()),
			read[target, []person]("thing.people"),
		}, want: []string{
			`the --json of thing.b is the protobuf message Thread; give a type of its own (command-result)`,
			`the --json of thing.c is the protobuf message Thread; give a type of its own (command-result)`,
			`the --json of thing.d is a map[string]interface {}; give a type of its own (command-result)`,
			`the --json of thing.f is a bare list, which nothing can be added to; give an object with the list as items (list-bare)`,
			`the result of thing.people is a bare list, which nothing can be added to; give an object with the list as items (list-bare)`,
			`thing.a does not declare its --json; set JSON to the type, or to NoJSON (command-result)`,
			`wrongResult: isDraft is the wrong name; write draft, since a yes/no name needs no is (name-is)`,
		}},
		"a list by another name": {declare: []func(*loader){
			read[target, struct {
				People []person `json:"people"`
				Error  string   `json:"error,omitempty"`
			}]("thing.people"),
			verbOf("thing.list", reflect.TypeFor[struct {
				Things []person `json:"things"`
				Dir    string   `json:"dir"`
			}]()),
			verbOf("thing.state", reflect.TypeFor[struct {
				Checked bool     `json:"checked"`
				Things  []person `json:"things"`
			}]()),
			verbOf("thing.both", reflect.TypeFor[struct {
				People []person `json:"people"`
				Things []person `json:"things"`
			}]()),
			verbOf("thing.right", reflect.TypeFor[struct {
				Items []person `json:"items"`
			}]()),
		}, want: []string{
			`the --json of thing.list is a list in things; give it in items (list-named)`,
			`the result of thing.people is a list in people; give it in items (list-named)`,
		}},
		"settings": {declare: []func(*loader){func(l *loader) {
			l.settings([]settings.Field{
				{Key: settings.KeyDictationOtherAudio, Type: settings.Enum, Enum: []string{"do_nothing", "lower"}},
				{Key: settings.KeyDefaultModel, Type: settings.Enum, Enum: []string{"claude-opus-5-5[1m]"}},
				{Key: settings.KeyBranchPrefix, Type: settings.String, Default: "my_prefix"},
			})
		}}, want: []string{
			`dictation.other_audio has the value "do_nothing"; write "do-nothing" (value-spelling)`,
		}},
		"two flags for one yes/no": {declare: []func(*loader){
			verbOf("thing.show", command.NoJSON, command.ArgSpec{Name: "open", Type: command.Bool}, command.ArgSpec{Name: "close", Type: command.Bool}),
			verbOf("thing.hide", command.NoJSON, command.ArgSpec{Name: "show", Type: command.Enum, Enum: []string{"merged"}}, command.ArgSpec{Name: "hide", Type: command.Bool}),
		}, want: []string{
			`thing.show has --open and --close for one yes/no; keep --open, whose =false says the other (flag-pair)`,
		}},
		"a flag that is the app's own": {declare: []func(*loader){
			verbOf("thing.send", command.NoJSON,
				command.ArgSpec{Name: "draft", Type: command.String, Description: "The composer's draft (the GUI sets it)"},
				command.ArgSpec{Name: "shown", Type: command.String, Description: "Set by the confirmation: what was shown"},
				command.ArgSpec{Name: "theme", Type: command.String, Description: "Also set it as the app's theme"}),
		}, want: []string{
			`thing.send: --draft is a flag that its doc says nobody but the app sets; mark it Internal, or say what a script has of it (command-internal)`,
			`thing.send: --shown is a flag that its doc says nobody but the app sets; mark it Internal, or say what a script has of it (command-internal)`,
		}},
		"a rename that begins with the name": {declare: []func(*loader){
			verbOf("thing.rename", command.NoJSON, command.ArgSpec{Name: "name", Required: true, Positional: true}, command.ArgSpec{Name: "thing"}),
			verbOf("place.rename", command.NoJSON, command.ArgSpec{Name: "place", Required: true, Positional: true}, command.ArgSpec{Name: "name", Required: true, Positional: true}),
			verbOf("thread.rename", command.NoJSON, command.ArgSpec{Name: "name", Required: true, Positional: true}, command.ArgSpec{Name: "thread"}),
		}, want: []string{
			`thing.rename does not begin with the thing; write thing rename <thing> <name> (thing-first)`,
		}},
		"a method of the plugin protocol": {declare: []func(*loader){func(l *loader) {
			// The plugin writes what it sends and its answers; the host the rest, which is a
			// result also where the plugin hands it back (place).
			l.method(pluginproto.Method{Name: "thing/send", Params: reflect.TypeFor[sent](), Result: reflect.TypeFor[given]()})
			l.method(pluginproto.Method{Name: "thing/told", FromHost: true, Notification: true, Params: reflect.TypeFor[given]()})
			l.method(pluginproto.Method{Name: "thing/asked", FromHost: true, Params: reflect.TypeFor[place](), Result: reflect.TypeFor[answer]()})
			l.out.enums = append(l.out.enums,
				enum{decl: decl{name: "sdk.LevelInfo"}, values: []string{"info"}, untyped: true},
				enum{decl: decl{name: "sdk.LevelError"}, values: []string{"error"}, untyped: true})
		}}, want: []string{
			`answer: threadId is the wrong name; write thread, since an argument is named for what it names; only a result has its id (name-id)`,
			`given: the list labels is left out when it is empty; take omitempty away and give [] instead (list-absent)`,
			`sent: level is a text whose doc lists its values; declare a type with them (value-in-doc)`,
			`sent: projectId is the wrong name; write project, since an argument is named for what it names; only a result has its id (name-id)`,
		}},
		"the plugin protocol and its facts": {declare: []func(*loader){func(l *loader) {
			l.out.enums = []enum{
				{decl: decl{name: "sdk.CloseGone"}, values: []string{"context_gone"}, beside: []string{"context_gone", "idle"}},
				{decl: decl{name: "sdk.BuildOK"}, values: []string{"ok"}, beside: []string{"ok", "failed"}},
				{decl: decl{name: "sdk.ToastError"}, values: []string{"error"}, beside: []string{"info", "error"}},
			}
			l.out.facts = []member{{decl: decl{name: "project.slug"}}, {decl: decl{name: "thread.id"}}}
		}}, want: []string{
			`sdk.BuildOK has the value "ok"; the contract's word is "done" (value-word)`,
			`sdk.CloseGone has the value "context_gone"; write "context-gone" (value-spelling)`,
			`when: project.slug is the wrong name; write project.repo, since a repository is named repo everywhere (name-slug)`,
		}},
	} {
		t.Run(name, func(t *testing.T) {
			l := loader{source: newSource("../.."), seen: map[reflect.Type]int{}}
			for _, declare := range tc.declare {
				declare(&l)
			}
			var got []string
			for _, p := range check(l.out) {
				got = append(got, p.text+" ("+p.rule+")")
			}
			slices.Sort(got)
			if !slices.Equal(got, tc.want) {
				t.Errorf("got:")
				for _, line := range got {
					if !slices.Contains(tc.want, line) {
						t.Error("  + ", line)
					}
				}
				for _, line := range tc.want {
					if !slices.Contains(got, line) {
						t.Error("  - ", line)
					}
				}
			}
		})
	}
}

type args struct {
	RepoSlug  string   `json:"repoSlug"`
	ProjectID string   `json:"projectId"`
	ThreadIDs []string `json:"threadIds,omitempty"`
}

type names struct {
	HeadRepoSlug string    `json:"headRepoSlug"`
	AuthorIsBot  bool      `json:"authorIsBot"`
	IsError      bool      `json:"isError"`
	FinishedAt   time.Time `json:"finishedAt,omitzero"`
	LastUpdated  time.Time `json:"lastUpdated,omitzero"`
	SnoozedUntil time.Time `json:"snoozedUntil,omitzero"`
	At           time.Time `json:"at,omitzero"`
	Status       phase     `json:"status"`
	LastStatus   phase     `json:"lastStatus"`
	Data         []byte    `json:"data"`
	MimeType     string    `json:"mimeType"`
	InputCut     bool      `json:"inputCut"`
	BaseRevision string    `json:"baseRevision"`
	FetchedAt    time.Time `json:"fetchedAt,omitzero"`
	LastError    string    `json:"lastError"`
	Size         int64     `json:"size,string"`
	Level        string    `json:"level" doc:"Of a log line: debug, info or error."`
	Untagged     bool
}

type cut struct {
	Checks          []string `json:"checks"`
	ChecksTruncated bool     `json:"checksTruncated"`
	Mine            []string `json:"mine"`
	MineTotal       int      `json:"mineTotal"`
	Labels          []string `json:"labels,omitempty"`
}

type silent struct {
	Repositories []string `json:"repositories" doc:"The best matches first, at most 20."`
}

type counted struct {
	Lines     []string `json:"lines" doc:"The first 50 of them."`
	LineCount int      `json:"lineCount"`
}

type paged struct {
	Threads []string `json:"threads"`
	Next    string   `json:"next,omitempty"`
}

// bothWays is a page of a list that is read both ways.
type bothWays struct {
	Items  []string `json:"items"`
	Before string   `json:"before,omitempty"`
	After  string   `json:"after,omitempty"`
}

type bothWaysWrong struct {
	Entries []string `json:"entries"`
	Earlier bool     `json:"earlier"`
	Before  string   `json:"before,omitempty"`
	More    bool     `json:"more"`
}

type listPage struct {
	Items []string `json:"items"`
	More  bool     `json:"more"`
	Next  string   `json:"next,omitempty"`
}

type numberedPage struct {
	Items []string `json:"items"`
	More  bool     `json:"more"`
	Next  int      `json:"next,omitempty"`
}

type nestedPage struct {
	Unseen int      `json:"unseen"`
	Closed listPage `json:"closed"`
}

type textPart struct {
	Text string `json:"text"`
	Next int64  `json:"next,omitempty"`
}

type textEnd struct {
	Text string `json:"text"`
	Size int64  `json:"size"`
}

type textBack struct {
	Text   string `json:"text"`
	Before int    `json:"before,omitempty"`
}

type afterArgs struct {
	After string `json:"after,omitempty"`
}

type bothArgs struct {
	Before string `json:"before,omitempty"`
	After  string `json:"after,omitempty"`
}

type beforeArgs struct {
	Before int `json:"before,omitempty"`
}

type offsetArgs struct {
	Offset int64 `json:"offset,omitempty"`
}

type partArgs struct {
	Part int `json:"part,omitempty"`
}

type cursorArgs struct {
	Cursor string `json:"cursor,omitempty"`
}

// part is one blob, which says truncated.
type part struct {
	Contents  []byte `json:"contents"`
	Truncated bool   `json:"truncated"`
}

// textBesideList has a text that can be cut, and a list that never is.
type textBesideList struct {
	Input          string   `json:"input"`
	InputTruncated bool     `json:"inputTruncated"`
	Questions      []string `json:"questions"`
}

type commandArgs struct {
	target
	ThreadID string  `json:"threadId"`
	HeadSha  string  `json:"headSha"`
	Method   method  `json:"method,omitempty"`
	Limit    int     `json:"limit,omitempty" doc:"At most this many. 50 if left out."`
	Quote    *quoted `json:"quote,omitempty"`
}

// quoted is an argument that is an object: a flag for each of its members.
type quoted struct {
	File  string `json:"file"`
	Lines string `json:"lines,omitempty"`
}

// sent is what a plugin sends: its arguments.
type sent struct {
	ProjectID string `json:"projectId"`
	Level     string `json:"level" doc:"LevelInfo or LevelError."`
	Place     place  `json:"place"`
}

// given is what the host gives.
type given struct {
	ThreadID string   `json:"threadId"`
	Labels   []string `json:"labels,omitempty"`
}

// place is what the host gives and a plugin hands back.
type place struct {
	ThreadID string `json:"threadId,omitempty"`
}

// answer is a plugin's answer to the host.
type answer struct {
	ThreadID string   `json:"threadId"`
	Labels   []string `json:"labels,omitempty"`
}

type wrongResult struct {
	IsDraft bool `json:"isDraft"`
}

// TestSource: what is read from the Go files alone, with its place.
func TestSource(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "sdk"), 0o755); err != nil {
		t.Fatal(err)
	}
	text := `package sdk

const (
	MethodSend = "send"
	EnvHome    = "HOME"
	Capability = "view.page.v1"
	Prefix     = "flag:"
	hidden     = "hidden"
	CloseIdle  = "idle"
	CloseGone  = "context_gone"
)

type Notice struct {
	At   time.Time ` + "`json:\"at,omitzero\"`" + `
	Data []byte    ` + "`json:\"data\"`" + `
	None string
}

var hostFacts = map[string]int{"project.slug": 1}
`
	if err := os.WriteFile(filepath.Join(root, "sdk", "sdk.go"), []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	s := newSource(root)
	var got []string
	for _, e := range s.constants("sdk") {
		got = append(got, e.pos.String()+" "+e.name+" "+e.values[0])
	}
	for _, o := range s.structs("sdk", nil) {
		for _, f := range o.fields {
			got = append(got, f.pos.String()+" "+o.name+" "+f.name+" "+string(f.kind))
		}
	}
	for _, f := range s.keys("sdk", "hostFacts") {
		got = append(got, f.pos.String()+" "+f.name)
	}
	for _, name := range []string{"HOME", "view.page.other", "nothing"} {
		got = append(got, s.literal("sdk", name).pos.String()+" "+name)
	}
	want := []string{
		"sdk/sdk.go:9 sdk.CloseIdle idle", "sdk/sdk.go:10 sdk.CloseGone context_gone",
		"sdk/sdk.go:14 sdk.Notice at time", "sdk/sdk.go:15 sdk.Notice data bytes",
		"sdk/sdk.go:19 project.slug",
		"sdk/sdk.go:5 HOME", "sdk:0 view.page.other", "sdk:0 nothing",
	}
	if !slices.Equal(got, want) || len(s.errs) > 0 {
		t.Errorf("got %q, %v", got, s.errs)
	}
	if s.files("none"); len(s.errs) != 1 {
		t.Errorf("a directory without Go files: %v", s.errs)
	}
}

// TestManifestRead: plugin.json is read from its types, as what an author writes, with the
// values of each closed set in it.
func TestManifestRead(t *testing.T) {
	c, err := load("../..")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Manifest", "CommandSpec", "ArgSpec", "SurfaceSpec", "WakeSpec", "WakeArgSpec"} {
		i := slices.IndexFunc(c.types, func(o object) bool { return o.name == name })
		if i < 0 || !c.types[i].args {
			t.Errorf("%s is not read", name)
		}
	}
	i := slices.IndexFunc(c.types, func(o object) bool { return o.name == "ArgSpec" })
	if i >= 0 {
		j := slices.IndexFunc(c.types[i].fields, func(m member) bool { return m.name == "type" })
		if j < 0 || c.types[i].fields[j].kind != oneOf || !slices.Equal(c.types[i].fields[j].values, pluginsdk.ArgType("").Values()) {
			t.Errorf("ArgSpec.type is not a closed set")
		}
	}
	for _, name := range []string{"ArgType", "ArgContext", "PluginScope", "PluginMenu", "PluginWakeArgType"} {
		if !slices.ContainsFunc(c.enums, func(e enum) bool { return e.name == name && len(e.values) > 0 }) {
			t.Errorf("no values of %s", name)
		}
	}
}
