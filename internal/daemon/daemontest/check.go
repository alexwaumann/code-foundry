package daemontest

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/gh"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// world is a daemon, a page in it and what the actions so far have made there.
type world struct {
	*Daemon
	t    *testing.T // of the whole story
	page *page
	// ids are what "$thread" in the table stands for.
	ids map[string]string
	// opened is what the page watches for each of watched, or what the story reads in its place.
	opened map[string]string
	// own is what of opened a page may not watch (kept), which the story reads as the user
	// (shows).
	own []string
	// ember is Ember's thread, once it has one.
	ember string
	// read is the number of the message up to which the page has been compared with new reads.
	read uint64
	// broken: an action did not run, so those after it have nothing to go by.
	broken bool
}

var idRE = regexp.MustCompile(`\$[a-z][a-zA-Z]*`)

// fill puts the ids in, and says which of them there are not.
func (w *world) fill(s string) (out string, missing []string) {
	return idRE.ReplaceAllStringFunc(s, func(id string) string {
		v, ok := w.ids[id[1:]]
		if !ok {
			missing = append(missing, id)
		}
		return v
	}), missing
}

func (w *world) filled(t *testing.T, s string) string {
	t.Helper()
	out, missing := w.fill(s)
	if len(missing) > 0 {
		t.Fatalf("%s: there is no %v: an action before this one was to make it", s, missing)
	}
	return out
}

func (w *world) args(t *testing.T, args Args) map[string]any {
	t.Helper()
	text, err := json.Marshal(args)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]any{}
	if err := json.Unmarshal([]byte(w.filled(t, string(text))), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// open has the page watch everything that there now is to watch.
func (w *world) open(t *testing.T) {
	t.Helper()
	var more, over []string
	for _, watch := range watched {
		call, missing := w.fill(watch)
		if was := w.opened[watch]; len(missing) == 0 && was != call {
			if i := slices.Index(w.own, was); i >= 0 {
				w.own = slices.Delete(w.own, i, i+1)
			} else if was != "" {
				over = append(over, was) // of another thread, say, than the one it now is about
			}
			w.opened[watch] = call
			if w.kept(t, call) {
				w.own = append(w.own, call)
			} else {
				more = append(more, call)
			}
		}
	}
	if len(more) > 0 || len(over) > 0 {
		w.page.watch(t, more, over)
		w.read = 0
	}
}

// keptFromPages are the reads of what the user and Ember say to each other, which a page may not
// have (internal/store/plugin keptFromPages). The story reads them as the user instead: what
// it holds to Changes and Later is then what a new read gives before an action, when it has
// resolved and at the end. That their watches are told of each change, pageop's tests show.
var keptFromPages = []string{"ember.archive.list", "ember.followup.list", "ember.memory.list", "ember.request.list", "ember.request.messages", "ember.task.versions"}

// emberChat are the reads of a thread that keep Ember's chat from a page (internal/pageop).
var emberChat = []string{"thread.read", "thread.agents"}

// kept reports that a page may not watch the call.
func (w *world) kept(t *testing.T, call string) bool {
	t.Helper()
	name, args, _ := strings.Cut(call, " ")
	if slices.Contains(keptFromPages, name) {
		return true
	}
	if !slices.Contains(emberChat, name) {
		return false
	}
	var of struct {
		Thread string `json:"thread"`
	}
	if err := json.Unmarshal([]byte(args), &of); err != nil {
		t.Fatal(err)
	}
	if w.ember == "" {
		var status struct {
			ThreadID string `json:"threadId"`
		}
		if err := json.Unmarshal([]byte(w.command(t, true, "ember.status", nil)), &status); err != nil {
			t.Fatal(err)
		}
		w.ember = status.ThreadID // a reset keeps it
	}
	return of.Thread != "" && of.Thread == w.ember
}

// shows is what the page shows, with what the user reads now of what the page may not watch.
func (w *world) shows(t *testing.T) map[string]string {
	t.Helper()
	out := maps.Clone(w.page.shows)
	maps.Copy(out, w.readAll(t, w.own))
	return out
}

// late reports that a change of the resource may still be on its way when everything that a
// page's action waits for is there: what a terminal shows is told of a few times in a second,
// and nothing waits for GitHub.
func late(call string) bool {
	return strings.HasPrefix(call, "terminal.text ") || strings.HasPrefix(call, "pr.") || strings.HasPrefix(call, "repo.")
}

// fetchedAt is when GitHub was last asked. An answer with nothing new in it moves that time and
// is no change to tell of, so a page's may be older than that of a new read.
const fetchedAt = "fetchedAt"

// times say when the daemon last did or heard something, and searchUrl names it too. They move
// with work that no action asked for, so that only they have moved is no change that one made.
// lastActivityAt is told of every 15 seconds at most while a thread works, and refreshing says that
// GitHub is asked again.
var times = []string{fetchedAt, "projectsFetchedAt", "searchUrl", "lastActivityAt", "refreshing"}

// big reports that reading the resource takes longer than reading all the others. The page
// watches it like them, but it is read again only after an action that changed it or is to,
// and when the story ends.
func big(call string) bool { return call == "settings.get" || call == "command.list" }

// quiet takes what comes until nothing does any more, and everything that the page shows is
// what a new read gives. It fails for those where the two differ though nothing is on its way,
// and returns them. Then either the store does not publish the change, or only after its reply, or
// the resource's provider does not listen for it (plugin.On): that is what to mend.
func (w *world) quiet(t *testing.T, skip func(call string) bool) (old []string) {
	t.Helper()
	for {
		w.page.settle(t)
		for w.page.waits() && w.page.take(t) {
			continue // what it has just begun to watch
		}
		had, shows := w.page.taken, maps.Clone(w.page.shows)
		fresh := w.page.fresh(t, skip)
		w.page.settle(t)
		if w.page.taken > had {
			continue // the read may have what came in the meantime
		}
		old = differ(fresh, shows, fetchedAt)
		if len(old) > 0 && !slices.ContainsFunc(old, func(call string) bool { return !late(call) }) && w.page.take(t) {
			continue
		}
		for _, call := range old {
			t.Errorf("the page shows an old %s: nothing told it of a change%s", call, apart(shows[call], fresh[call]))
			w.page.shows[call] = fresh[call] // once is enough
		}
		w.read = w.page.taken
		return old
	}
}

// Run runs a story: each action after the one before it, in one daemon with one page open.
func Run(t *testing.T, github func(*gh.Options), actions []Action) {
	d := Start(t, github)
	w := &world{Daemon: d, t: t, page: openPage(t, d), ids: map[string]string{"Root": d.Root}, opened: map[string]string{}}
	// What the daemon finds out on its own soon after it starts.
	first := `pr.list has not authenticated`
	if github != nil {
		first = `notification.list {"closed":50} has review-requested`
	}
	w.open(t)
	w.comes(t, first, nil)
	for _, a := range actions {
		t.Run(a.Name, func(t *testing.T) { w.do(t, a) })
		if w.broken {
			return
		}
	}
	w.quiet(t, func(string) bool { return false })
}

// comes waits until the page shows what an Action's Until says.
func (w *world) comes(t *testing.T, until string, before map[string]string) {
	t.Helper()
	call, text, another := strings.Cut(w.filled(t, until), " has another ")
	least := 1
	if another {
		least += strings.Count(before[call], text)
	} else if c, x, lacks := strings.Cut(call, " lacks "); lacks {
		call, text, least = c, x, 0
	} else {
		call, text, _ = strings.Cut(call, " has ")
	}
	if slices.Contains(w.own, call) {
		w.ownComes(t, call, text, least)
		return
	}
	for !enough(w.page.shows[call], text, least) {
		if !w.page.take(t) {
			t.Fatalf("it never came to %s: %s", until, w.page.shows[call])
		}
	}
}

// enough is whether shows has text least times, or none at all for a least of 0 (lacks).
func enough(shows, text string, least int) bool {
	if least == 0 {
		return !strings.Contains(shows, text)
	}
	return strings.Count(shows, text) >= least
}

// ownComes follows a read that a page may not watch, as the user, until it has text least
// times (none at all for a least of 0).
func (w *world) ownComes(t *testing.T, call, text string, least int) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	if end, ok := t.Deadline(); ok { // as take
		ctx, cancel = context.WithDeadline(t.Context(), end.Add(-10*time.Second))
	}
	defer cancel()
	name, args, fields := parseCall(call)
	ch, err := w.reads.WatchData(ctx, plugin.DataCall{Resource: name, Args: args, Select: fields})
	if err != nil {
		t.Fatal(err)
	}
	shows := ""
	for v := range ch {
		if shows = string(v.Data); v.Err != nil {
			shows = string(plugin.ReadErrorCode(v.Err))
		}
		if enough(shows, text, least) {
			return
		}
	}
	t.Fatalf("it never came to %s with %s: %s", call, text, shows)
}

// waitsForNothing reports that what an Until says was there before the action, in a resource that
// showed the same when it resolved. The work that it stands for would then go on into the next
// action, which is blamed for what it changes.
func waitsForNothing(until string, before, reply map[string]string) bool {
	if call, text, lacks := strings.Cut(until, " lacks "); lacks {
		return !strings.Contains(before[call], text) && reply[call] == before[call]
	}
	call, text, once := strings.Cut(until, " has ")
	return once && !strings.HasPrefix(text, "another ") && strings.Contains(before[call], text) && reply[call] == before[call]
}

func resource(call string) string {
	name, _, _ := strings.Cut(call, " ")
	return name
}

func resources(calls []string) []string {
	var out []string
	for _, call := range calls {
		out = append(out, resource(call))
	}
	slices.Sort(out)
	return slices.Compact(out)
}

// do runs an action of the table and checks what the page then has.
func (w *world) do(t *testing.T, a Action) {
	w.broken = true
	for _, step := range a.Before {
		step(t, w)
		w.read = 0
	}
	w.open(t)
	if w.page.settle(t); w.page.taken > w.read {
		w.quiet(t, big)
	}
	before := w.shows(t)
	for _, step := range a.Meanwhile {
		step(t, w)
	}
	filled := w.args(t, a.Args)
	var result string
	var err error
	acted := ""
	if a.As != "" {
		result, err = w.runAs(t, w.filled(t, a.As), a.Name, filled)
	} else if op, ok := pageapi.Lookup(a.Name); ok && (op.Kind == pageapi.Action || a.Page) && op.Needs == "" && !a.User {
		result, err = w.page.act(t, a.Name, filled)
		acted = a.Name
	} else {
		result, err = w.run(t, a.User, a.Name, filled)
	}
	if err != nil {
		t.Fatalf("%v: %v", filled, err)
	}
	w.page.settleFor(t, acted)
	reply := w.shows(t)
	for _, problem := range shown(a, reply, func(s string) string { return w.filled(t, s) }) {
		t.Error(problem)
	}
	for id, path := range a.Makes {
		w.ids[id] = at(t, result, path)
	}
	w.open(t)
	for _, until := range a.Until {
		if call := w.filled(t, until); waitsForNothing(call, before, reply) {
			t.Fatalf("Until has %s, which was so before the action: it waits for nothing", call)
		}
		w.comes(t, until, before)
	}
	for _, call := range w.quiet(t, func(call string) bool {
		return big(call) && before[call] == w.page.shows[call] && !slices.Contains(strings.Fields(a.Changes+" "+a.Later), call)
	}) {
		delete(reply, call) // that it is old has been said
	}
	w.broken = false
	for _, problem := range listed(a, before, reply, w.shows(t)) {
		t.Error(problem)
	}
}

// shown holds what the page showed when an action resolved against its Shows.
func shown(a Action, reply map[string]string, filled func(string) string) (problems []string) {
	for _, want := range a.Shows {
		call, text, has := strings.Cut(want, " has ")
		if !has {
			call, text, _ = strings.Cut(want, " lacks ")
		}
		call = filled(call)
		if strings.Contains(reply[call], text) != has {
			problems = append(problems, fmt.Sprintf("Shows has %s: when the action resolved, the page showed %s", want, reply[call]))
		}
	}
	return problems
}

// listed holds what the page showed before an action, when that resolved and when all was over
// against what the table says.
func listed(a Action, before, reply, end map[string]string) (problems []string) {
	changes, later := strings.Fields(a.Changes), strings.Fields(a.Later)
	atReply, atEnd := differ(before, reply, times...), differ(before, end, times...)
	for _, name := range changes {
		if !slices.Contains(resources(atReply), name) {
			problems = append(problems, fmt.Sprintf("Changes has %s: the page did not show a change of it when the action resolved", name))
		}
	}
	for _, name := range later {
		if !slices.Contains(resources(atEnd), name) {
			problems = append(problems, fmt.Sprintf("Later has %s: it did not change", name))
		}
	}
	for _, call := range atReply {
		if name := resource(call); !slices.Contains(changes, name) && !slices.Contains(later, name) {
			problems = append(problems, fmt.Sprintf("it changed %s: add it to Changes%s", call, apart(before[call], reply[call])))
		}
	}
	for _, call := range differ(reply, end, times...) {
		if !slices.Contains(later, resource(call)) {
			problems = append(problems, fmt.Sprintf("%s changed after the action had resolved. If that is work that goes on after the reply, add it to Later; if not, the reply has to wait for it%s", call, apart(reply[call], end[call])))
		}
	}
	return append(problems, undeclared(a, append(atReply, atEnd...))...)
}

// undeclared is what a page's action or navigation changed of the reads that it does not say it
// changes, which a page that asked for it would not be shown when it resolves
// (pageapi.Operation.Changes).
func undeclared(a Action, changed []string) (problems []string) {
	op, ok := pageapi.Lookup(a.Name)
	if !ok || op.Kind == pageapi.Read || a.Asks {
		return nil
	}
	for _, name := range resources(changed) {
		if !slices.Contains(op.Changes(), name) {
			problems = append(problems, fmt.Sprintf("it changed %s, which %s does not declare: add it to its changes in pluginsdk/pageapi", name, a.Name))
		}
	}
	return problems
}

// at is what is at the path in a result, through the first of every list that has it.
func at(t *testing.T, result, path string) string {
	t.Helper()
	var v any
	if err := json.Unmarshal([]byte(result), &v); err != nil {
		t.Fatalf("result %s: %v", result, err)
	}
	if v = inResult(v, strings.Split(path, ".")); v == nil {
		t.Fatalf("there is no %s in the result %s", path, result)
	}
	return fmt.Sprint(v)
}

func inResult(v any, path []string) any {
	switch v := v.(type) {
	case []any:
		for _, item := range v {
			if found := inResult(item, path); found != nil {
				return found
			}
		}
		return nil
	case map[string]any:
		if len(path) > 0 {
			return inResult(v[path[0]], path[1:])
		}
	}
	if len(path) > 0 {
		return nil
	}
	return v
}
