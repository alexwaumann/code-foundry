package main

import (
	"fmt"
	"maps"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// report takes a problem: the declaration and what to write instead.
type report func(at decl, format string, args ...any)

// rule is one rule of the contract. docs/CONTRACT.md says why there is one.
type rule struct {
	name  string
	check func(contract, report)
}

// rules are all of them. Each looks at one thing, and a declaration breaks only the one that
// says what to write instead.
var rules = []rule{
	{name: "value-unset", check: eachValue(func(e enum, i int, r report) {
		if unset(e, spelled(e)[i]) {
			r(e.decl, "%s has the value %q for none; leave the field out instead", e.name, e.values[i])
		}
	})},
	{name: "value-spelling", check: eachValue(func(e enum, i int, r report) {
		if v := e.values[i]; !kebab.MatchString(v) && !isID(e) && !unset(e, spelled(e)[i]) {
			r(e.decl, "%s has the value %q; write %q", e.name, v, word(e, spelled(e)[i], spelled(e)))
		}
	})},
	{name: "value-word", check: eachValue(func(e enum, i int, r report) {
		v := e.values[i]
		if better := word(e, v, slices.Concat(spelled(e), e.beside)); kebab.MatchString(v) && better != v {
			r(e.decl, "%s has the value %q; the contract's word is %q", e.name, v, better)
		}
	})},
	{name: "value-twin", check: twins},
	{name: "value-in-doc", check: func(c contract, r report) {
		eachField(func(_ object, m member, r report) {
			if m.kind == text && (listsValues.MatchString(m.doc) || namesValues(c, m.doc)) {
				r(m.decl, "%s is a text whose doc lists its values; declare a type with them", m.name)
			}
		})(c, r)
	}},

	{name: "name-spelling", check: eachField(func(_ object, m member, r report) {
		if !camel.MatchString(m.name) {
			r(m.decl, "the field %q is not spelled like the others; write %q", m.name, join(split(m.name), ""))
		}
	})},
	{name: "name-slug", check: eachName(noSlug, "a repository is named repo everywhere")},
	{name: "name-id", check: eachName(noID, "an argument is named for what it names; only a result has its id")},
	{name: "name-is", check: eachName(noIs, "a yes/no name needs no is")},
	{name: "name-time", check: eachName(timeAt, "a time ends in At, and what ran has startedAt and endedAt")},
	{name: "name-at", check: eachField(func(t object, m member, r report) {
		if m.name == "at" && m.kind == moment && !slices.Contains(planned, t.name) {
			r(m.decl, "at does not say what happened then; write createdAt, or name what it was like archivedAt")
		}
	})},
	{name: "name-status", check: eachField(func(_ object, m member, r report) {
		w := split(m.name)
		if last := len(w) - 1; m.kind == oneOf && w[last] == "status" && !slices.Contains(statuses, m.typ) {
			r(m.decl, "%s says how far something is; write %s", m.name, join(append(w[:last], "state"), m.name))
		}
	})},
	{name: "name-truncated", check: eachName(truncatedName, "what is not whole is truncated everywhere")},
	{name: "name-bytes", check: eachName(bytesName, "bytes are contents, with mime beside them")},
	{name: "name-etag", check: eachName(etag, "a token that is only compared is an etag; a revision is a number")},
	{name: "name-error", check: eachName(errorName, "what was fetched has fetchedAt, refreshing and error")},

	{name: "number-as-text", check: eachField(func(_ object, m member, r report) {
		if m.kind == numeral {
			r(m.decl, "%s is a number written as text; make it a number, or an etag if it is only compared", m.name)
		}
	})},
	{name: "type-name", check: func(c contract, r report) {
		for _, t := range c.types {
			if strings.HasSuffix(t.name, "Response") {
				r(t.decl, "%s is named for the call that gives it; name it for what it is, like PullRequest", t.name)
			}
		}
	}},
	{name: "operation-name", check: func(c contract, r report) {
		for _, op := range c.operations {
			if !operationName.MatchString(op.name) {
				r(op.decl, "the operation %q is not words separated by dots; write it like thread.pr.link", op.name)
			}
		}
	}},

	{name: "flag-pair", check: flagPairs},
	{name: "flag-negative", check: negatives},
	{name: "filter", check: filters},
	{name: "empty-word", check: emptyWords},
	{name: "thing-first", check: thingFirst},
	{name: "list-bare", check: bareLists},
	{name: "list-named", check: namedLists},
	{name: "list-cut", check: cutLists},
	{name: "list-items", check: pagedLists},
	{name: "paging", check: paging},
	{name: "list-absent", check: eachField(func(t object, m member, r report) {
		if m.kind == list && m.optional && !t.args {
			r(m.decl, "the list %s is left out when it is empty; take omitempty away and give [] instead", m.name)
		}
	})},

	{name: "command-internal", check: func(c contract, r report) {
		for _, v := range c.commands {
			for _, a := range v.args {
				if setsItself.MatchString(a.doc) {
					r(v.decl, "%s: --%s is a flag that its doc says nobody but the app sets; mark it Internal, or say what a script has of it", v.name, a.name)
				}
			}
		}
	}},
	{name: "command-args", check: sameArgs},
	{name: "command-result", check: results},
	{name: "read-twin", check: readTwins},
	{name: "read-show", check: func(c contract, r report) {
		for _, v := range c.commands {
			if thing, show := strings.CutSuffix(v.name, ".show"); show && v.read {
				r(v.decl, "%s only reads; name it %s.list, with the thing for one of them, since what shows takes somebody somewhere", v.name, thing)
			}
		}
	}},
}

var (
	camel = regexp.MustCompile(`^[a-z][a-zA-Z0-9]*$`)
	// setsItself is a flag's doc that says that the caller does not set it.
	setsItself    = regexp.MustCompile(`(?i)\b(gui|app|window|cli|confirmation) sets it\b|\bset by the (gui|app|window|cli|confirmation)\b`)
	operationName = regexp.MustCompile(`^[a-z]+(\.[a-z-]+)+$`)
	// listsValues is a sentence, what follows a colon, or what a sentence says its field is (one
	// of), that is nothing but words in lower case with commas and an or between them: "Of a log
	// line: debug, info or error.", "State is running or exited."
	listsValues = regexp.MustCompile(`(^|: |\. )([A-Z][a-zA-Z]* is (one of )?)?([a-z0-9_-]+, )*[a-z0-9_-]+,? or [a-z0-9_-]+[.:;]`)
)

// namesValues reports a doc that names two of the constants that are values and have no type
// of their own: "NotifyInfo, NotifyWarning or NotifyError".
func namesValues(c contract, doc string) bool {
	named := 0
	for _, e := range c.enums {
		if _, name, ok := strings.Cut(e.name, "."); ok && e.untyped && regexp.MustCompile(`\b`+name+`\b`).MatchString(doc) {
			named++
		}
	}
	return named >= 2
}

func eachValue(check func(e enum, i int, r report)) func(contract, report) {
	return func(c contract, r report) {
		for _, e := range c.enums {
			for i := range e.values {
				check(e, i, r)
			}
		}
	}
}

// eachField is for the fields of the JSON objects, those of the arguments too.
func eachField(check func(t object, m member, r report)) func(contract, report) {
	return func(c contract, r report) {
		for _, t := range c.types {
			for _, m := range t.fields {
				check(t, m, func(at decl, format string, args ...any) { r(at, t.name+": "+format, args...) })
			}
		}
	}
}

// A fix gives the words of a name as they should be, or nothing where that takes somebody who
// knows what it is; ok is false for a name that is right.
type fix func(words []string, m member, beside []member) (better []string, ok bool)

// eachName is for everything that has a name: fields, flags and facts.
func eachName(f fix, why string) func(contract, report) {
	return func(c contract, r report) {
		name := func(at decl, m member, flag string, beside []member) {
			better, wrong := f(split(m.name), m, beside)
			if !wrong {
				return
			}
			if len(better) == 0 {
				r(at, "%s: %s is the wrong name; %s", at.name, flag+m.name, why)
				return
			}
			r(at, "%s: %s is the wrong name; write %s, since %s", at.name, flag+m.name, flag+join(better, m.name), why)
		}
		for _, t := range c.types {
			for _, m := range t.fields {
				at := m.decl
				at.name = t.name
				name(at, m, "", t.fields)
			}
		}
		for _, v := range c.commands {
			for _, a := range v.args {
				name(v.decl, a.member, "--", nil)
			}
		}
		for _, m := range c.facts {
			at := m.decl
			at.name = "when"
			name(at, m, "", nil)
		}
	}
}

func noSlug(w []string, _ member, _ []member) ([]string, bool) {
	i := slices.IndexFunc(w, func(s string) bool { return s == "slug" || s == "slugs" })
	if i < 0 {
		return nil, false
	}
	before := w[:i]
	if i > 0 && (w[i-1] == "repo" || w[i-1] == "github") {
		before = w[:i-1]
	}
	return slices.Concat(before, []string{strings.Replace(w[i], "slug", "repo", 1)}, w[i+1:]), true
}

func noID(w []string, m member, _ []member) ([]string, bool) {
	last := len(w) - 1
	if !m.arg || last == 0 || w[last] != "id" && w[last] != "ids" {
		return nil, false
	}
	better := slices.Clone(w[:last])
	if w[last] == "ids" {
		better[last-1] += "s"
	}
	return better, true
}

func noIs(w []string, m member, _ []member) ([]string, bool) {
	i := slices.Index(w, "is")
	if m.kind != yesNo || i < 0 {
		return nil, false
	}
	better := slices.Concat(w[:i], w[i+1:])
	if name := join(better, m.name); name == "repo" || name == "error" {
		return nil, true // that is the name of something else
	}
	return better, true
}

func timeAt(w []string, m member, _ []member) ([]string, bool) {
	last := len(w) - 1
	if m.kind == moment && w[last] != "at" && w[last] != "until" {
		return nil, true
	}
	if last > 0 && w[last] == "at" && slices.Contains([]string{"finished", "exited", "completed", "done"}, w[last-1]) {
		return slices.Concat(w[:last-1], []string{"ended", "at"}), true
	}
	return nil, false
}

func bytesName(w []string, m member, _ []member) ([]string, bool) {
	if m.kind == bytes && m.name != "contents" {
		return []string{"contents"}, true
	}
	return []string{"mime"}, slices.Equal(w, []string{"mime", "type"})
}

func truncatedName(w []string, _ member, _ []member) ([]string, bool) {
	i := slices.Index(w, "cut")
	if i < 0 {
		return nil, false
	}
	return slices.Concat(w[:i], []string{"truncated"}, w[i+1:]), true
}

func etag(w []string, m member, _ []member) ([]string, bool) {
	last := len(w) - 1
	return slices.Concat(w[:last], []string{"etag"}), m.kind == text && w[last] == "revision"
}

func errorName(w []string, _ member, beside []member) ([]string, bool) {
	fetched := slices.ContainsFunc(beside, func(m member) bool { return m.name == "fetchedAt" })
	if i := len(w) - 2; fetched && i >= 0 && (w[i] == "last" && w[i+1] == "error" || w[i] == "fetch" && w[i+1] == "failed") {
		return slices.Concat(w[:i], []string{"error"}), true
	}
	return nil, false
}

// right is a name as it would be without its problems, to compare a flag with an argument.
func right(m member) string {
	for _, f := range []fix{noSlug, noID, noIs, bytesName, etag} {
		if better, wrong := f(split(m.name), m, nil); wrong {
			m.name = join(better, m.name)
		}
	}
	return strings.Join(split(m.name), "-")
}

// running are the values of everything that runs. Two sets of nothing else say the same of
// two things, as they should, and are not one type for that.
var running = []string{"cancelled", "done", "failed", "pending", "queued", "running"}

// twins are types with the same values, as far as they will be once their values are right.
func twins(c contract, r report) {
	first := map[string]enum{}
	for _, e := range c.enums {
		values := agreed(e)
		// A flag has the values of its operation's type, and a protocol constant only its own.
		if strings.ContainsAny(e.name, " .") || !slices.ContainsFunc(values, func(v string) bool { return !slices.Contains(running, v) }) {
			continue
		}
		key := strings.Join(values, " ")
		a, ok := first[key]
		if !ok {
			first[key] = e
			continue
		}
		if a.name > e.name {
			a, e = e, a
		}
		r(e.decl, "%s has the same values as %s; use one type for both", e.name, a.name)
	}
}

// opposites are yes/no flags that say the same thing turned round.
var opposites = map[string]string{"open": "close", "on": "off", "show": "hide", "enable": "disable"}

// flagPairs finds two flags for one yes/no: --close beside --open leaves it unsaid what
// --open=false does.
func flagPairs(c contract, r report) {
	for _, v := range c.commands {
		has := func(name string) bool {
			return slices.ContainsFunc(v.args, func(a flagged) bool { return a.kind == yesNo && a.name == name })
		}
		for _, yes := range slices.Sorted(maps.Keys(opposites)) {
			if no := opposites[yes]; has(yes) && has(no) {
				r(v.decl, "%s has --%s and --%s for one yes/no; keep --%s, whose =false says the other", v.name, yes, no, yes)
			}
		}
	}
}

// thingFirst finds a <thing>.rename that does not begin with the thing, as project.rename
// does: who has learned one of them would give another the name for the thing. A thread's verbs
// take theirs as --id, since it is mostly the caller's own.
func thingFirst(c contract, r report) {
	for _, v := range c.commands {
		thing, rename := strings.CutSuffix(v.name, ".rename")
		// A thread's verbs take theirs as --thread, since it is mostly the caller's own.
		if !rename || thing == "thread" || !slices.ContainsFunc(v.args, func(a flagged) bool { return a.name == thing }) {
			continue
		}
		first := slices.IndexFunc(v.args, func(a flagged) bool { return a.positional })
		if first < 0 || v.args[first].name != thing {
			r(v.decl, "%s does not begin with the %s; write %s <%s> <name>", v.name, thing, strings.ReplaceAll(v.name, ".", " "), thing)
		}
	}
}

// bareLists finds a result that is a list by itself, which can gain no field: not even that
// there is more of it.
func bareLists(c contract, r report) {
	check := func(at decl, what string, t reflect.Type) {
		if t == nil || t.Kind() != reflect.Slice {
			return
		}
		r(at, "%s is a bare list, which nothing can be added to; give an object with the list as items", what)
	}
	for _, op := range c.operations {
		check(op.decl, "the result of "+op.name, op.result)
	}
	for _, v := range c.commands {
		check(v.decl, "the --json of "+v.name, v.json)
	}
}

// aboutLists are the fields that tell something of the list beside them.
var aboutLists = []string{"total", "error", "fetchedAt", "readAt", "refreshing", "etag"}

// namedLists finds a result that is one list, always whole, under another name than items (one that
// is cut is list-items' to find): that of a <thing>.list, and any with nothing in it but the list
// and what is about it. A result with several lists names each, and one with facts of its own is
// a record that has a list, unless it is a <thing>.list (mcp.list's checked stands beside items).
func namedLists(c contract, r report) {
	check := func(at decl, what, name string, t reflect.Type) {
		if t != nil && t.Kind() == reflect.Pointer {
			t = t.Elem()
		}
		if t == nil || t.Kind() != reflect.Struct {
			return
		}
		var lists []string
		alone := true
		for _, f := range pageapi.Fields(t) {
			if slices.Contains([]string{"more", "next", "before", "after"}, f.Name) {
				return
			}
			if kindOf(f.Type) == list {
				lists = append(lists, f.Name)
			} else if !slices.Contains(aboutLists, f.Name) {
				alone = false
			}
		}
		if len(lists) == 1 && lists[0] != "items" && (alone || strings.HasSuffix(name, ".list")) {
			r(at, "%s is a list in %s; give it in items", what, lists[0])
		}
	}
	for _, op := range c.operations {
		check(op.decl, "the result of "+op.name, op.name, op.result)
	}
	for _, v := range c.commands {
		check(v.decl, "the --json of "+v.name, v.name, v.json)
	}
}

func lists(t object) []member {
	return slices.DeleteFunc(slices.Clone(t.fields), func(m member) bool { return m.kind != list })
}

// says finds a doc by which a list ends at some number: "At most 20.", "By name, up to 200."
var says = regexp.MustCompile(`(?i)(^|[,:;.] )(at most|up to|the (first|last)) [0-9]`)

// cutLists finds the lists that are cut and do not say so, and the other names for more and total.
func cutLists(c contract, r report) {
	for _, t := range c.types {
		for _, m := range lists(t) {
			tells := []string{"more", "next", "before", "after", "total"}
			told := slices.ContainsFunc(t.fields, func(m member) bool { return slices.Contains(tells, m.name) })
			if !t.args && !told && says.MatchString(m.doc) {
				r(m.decl, "%s: the list %s ends at some number and does not say when it did; give it as {items, more, total}", t.name, m.name)
			}
		}
		for _, m := range t.fields {
			at, w := m.decl, split(m.name)
			at.name = t.name
			of := func(l member) bool { return l.name+"Total" == m.name || m.name == "totalCount" }
			// inputTruncated beside the text input is about that one.
			text := slices.ContainsFunc(t.fields, func(f member) bool { return f.kind != list && f.name+"Truncated" == m.name })
			switch last := w[len(w)-1]; {
			case len(lists(t)) == 0:
			case m.kind == yesNo && !text && (last == "truncated" || slices.Equal(w, []string{"has", "more"})):
				r(at, "%s: %s is another word for more; give the list as {items, more, total}", t.name, m.name)
			case m.kind == number && slices.ContainsFunc(lists(t), of):
				r(at, "%s: %s is another word for total; give the list as {items, more, total}", t.name, m.name)
			}
		}
	}
}

// pagedLists finds a list that has the right words beside it and is not {items, more}, or
// for one read both ways {items, before, after}. Of several lists nobody could tell which one
// they are about, so those are left to cutLists.
func pagedLists(c contract, r report) {
	for _, t := range c.types {
		has := func(name string) bool {
			return slices.ContainsFunc(t.fields, func(m member) bool { return m.name == name })
		}
		l := lists(t)
		both := has("before") || has("after")
		if t.args || len(l) != 1 || !has("more") && !has("next") && !has("total") && !both {
			continue
		}
		if l[0].name != "items" {
			r(t.decl, "%s: the list %s can be cut short; name it items", t.name, l[0].name)
		}
		switch {
		case both && (has("more") || has("next")):
			r(t.decl, "%s is read both ways, and its before and after say where there are more; leave out more and next", t.name)
		case !both && !has("more"):
			r(t.decl, "%s does not say whether there are more; add more beside its list", t.name)
		}
	}
}

// otherPaging are the names that other programs give a number to page with.
var otherPaging = []string{"page", "part", "chunk", "skip", "first", "last", "index", "position", "from"}

// paging holds every call that gives its answer in parts to one of two ways, so that one
// function can read any of them to the end: a list goes on with after (and back with before),
// which are texts, and one text or file with offset, a number. What the answer gives as next
// (or before, or after) is what the next call takes.
func paging(c contract, r report) {
	for _, op := range c.operations {
		pagedCall(op.decl, op.args, op.result, r)
	}
	for _, v := range c.commands {
		args := make([]member, len(v.args))
		for i, a := range v.args {
			args[i] = a.member
		}
		pagedCall(v.decl, args, v.json, r)
	}
}

func pagedCall(at decl, args []member, result reflect.Type, r report) {
	if result == nil || bare(result).Kind() != reflect.Struct || undeclared(result) != "" {
		return
	}
	arg := func(name string) kind {
		if i := slices.IndexFunc(args, func(m member) bool { return m.name == name }); i >= 0 {
			return args[i].kind
		}
		return ""
	}
	lists, asked := cursors(result, true)
	for _, a := range args {
		if lists+len(asked) > 0 && (a.name == "cursor" || a.kind == number && slices.Contains(otherPaging, a.name)) {
			r(at, "%s takes %s, which is another way to page; a list goes on with after, and one text or file with offset", at.name, a.name)
		}
	}
	gives := func(name string) bool {
		return slices.ContainsFunc(asked, func(m member) bool { return m.name == name })
	}
	switch {
	case arg("offset") == "":
	case lists > 0:
		r(at, "%s takes offset for a list, which can change between two pages; take after, and give next", at.name)
	case !gives("next"):
		r(at, "%s takes offset and does not give the next one; add next, left out at the end", at.name)
	}
	if lists > 0 && arg("after") != "" && !gives("next") && !gives("after") {
		r(at, "%s takes after and does not give the next one; add next, left out at the end", at.name)
	}
	for _, m := range asked {
		if lists > 0 && m.kind == number {
			r(at, "%s gives %s as a number, and a list's is a text; a place in a list moves when the list changes", at.name, m.name)
			continue
		}
		takes, want := m.name, m.kind
		if m.name == "next" {
			if takes = "after"; m.kind == number {
				takes = "offset"
			}
		}
		if arg(takes) != want {
			r(at, "%s gives %s and does not take it back; add %s, a %s", at.name, m.name, takes, want)
		}
	}
}

// cursors reads how many lists of items a result has, itself or in a field, and the next, before
// and after it says where to go on with. A field that is a record without a list, such as the
// thread of a wait, is about something else.
func cursors(t reflect.Type, top bool) (lists int, asked []member) {
	for _, f := range pageapi.Fields(bare(t)) {
		switch k := kindOf(f.Type); {
		case k == list && f.Name == "items":
			lists++
		case slices.Contains([]string{"next", "before", "after"}, f.Name) && (k == text || k == number):
			asked = append(asked, member{decl: decl{name: f.Name}, kind: k})
		case k == other && top && bare(f.Type).Kind() == reflect.Struct:
			if n, in := cursors(f.Type, false); n > 0 {
				lists, asked = lists+n, append(asked, in...)
			}
		}
	}
	return lists, asked
}

// sameArgs holds a command to the operation of its name.
func sameArgs(c contract, r report) {
	for _, v := range c.commands {
		i := slices.IndexFunc(c.operations, func(op operation) bool { return op.name == v.name })
		if i < 0 {
			continue
		}
		flags := map[string]flagged{}
		// A command line that takes the caller's thread or worktree in an argument of its own
		// may leave out what that names (pr.open's repo, from the thread); a page names it.
		fromContext := false
		for _, a := range v.args {
			flags[right(a.member)] = a
			fromContext = fromContext || a.cliOnly && a.filled
		}
		for _, of := range flagsOf(c, c.operations[i], flags) {
			name, arg := of.name, of.arg
			flag, ok := flags[name]
			delete(flags, name)
			if !ok || flag.cliOnly {
				r(v.decl, "%s has no --%s, which the page operation of that name takes; add it", v.name, name)
				continue
			}
			if fromContext && flag.optional || ownToAPluginPage[v.name+" "+name] {
				flag.filled = true
			}
			if why := differ(flag, arg); why != "" {
				r(v.decl, "%s: --%s %s; make them the same", v.name, name, why)
			}
		}
		for name, flag := range flags {
			if !flag.cliOnly {
				r(v.decl, "%s has --%s, which the page operation of that name does not take; add it there, or set CLIOnly", v.name, name)
			}
		}
	}
}

// ownToAPluginPage are the arguments that name a plugin's page's own plugin: the page leaves them
// out, so the operation's are optional, and every other caller, the command line too, gives them.
var ownToAPluginPage = map[string]bool{"plugin.open plugin": true}

// opFlag is an argument of an operation as the command line spells it.
type opFlag struct {
	name string
	arg  member
}

// flagsOf are the flags that an operation's arguments are on the command line. An argument that
// is an object is one flag that takes it as JSON, as a read's command does (git.log's --base);
// where the command has no flag of that name, it is a flag for each of its members, named for the
// two as plugin.CommandArg passes an action's (composer.stage's --quote-file).
func flagsOf(c contract, op operation, flags map[string]flagged) []opFlag {
	var out []opFlag
	for _, arg := range op.args {
		_, whole := flags[right(arg)]
		i := slices.IndexFunc(c.types, func(t object) bool { return t.name == arg.typ })
		if arg.kind != other || whole || i < 0 {
			out = append(out, opFlag{right(arg), arg})
			continue
		}
		for _, f := range c.types[i].fields {
			f.optional = f.optional || arg.optional
			out = append(out, opFlag{right(arg) + "-" + right(f), f})
		}
	}
	return out
}

// elsewise is a default in an argument's doc: an operation declares it nowhere else.
var elsewise = regexp.MustCompile(`(\d+) if left out`)

// differ says how a flag is not the argument, or "".
func differ(flag flagged, arg member) string {
	standard := ""
	if m := elsewise.FindStringSubmatch(arg.doc); m != nil {
		standard = m[1]
	}
	sorted := func(values []string) []string { return slices.Sorted(slices.Values(values)) }
	switch {
	// A command that acts on each of several (thread.archive) takes the one that a page names.
	case flag.ids && flag.kind == list && arg.kind == text:
	case flag.kind != arg.kind:
		return "is a " + string(flag.kind) + ", and the page operation's a " + string(arg.kind)
	case flag.kind == oneOf && !slices.Equal(sorted(flag.values), sorted(arg.values)):
		return "has other values than the page operation's"
	case flag.optional && !arg.optional && !flag.filled:
		return "can be left out, and the page operation's cannot"
	case !flag.optional && arg.optional && !flag.filled:
		return "is required, and the page operation's is not"
	case flag.kind == number && flag.standard != standard:
		return fmt.Sprintf("has the default %q, and the doc of the page operation's says %q", flag.standard, standard)
	}
	return ""
}

// results holds a command's --json to a type that is declared, and to its operation's.
func results(c contract, r report) {
	for _, v := range c.commands {
		if v.json == nil {
			r(v.decl, "%s does not declare its --json; set JSON to the type, or to NoJSON", v.name)
			continue
		}
		if why := undeclared(v.json); why != "" {
			r(v.decl, "the --json of %s is %s; give a type of its own", v.name, why)
			continue
		}
		for _, op := range c.operations {
			if op.name != v.name || bare(op.result) == bare(v.json) {
				continue
			}
			// An operation where the user may pick the thread in the app (pick) gives the page
			// nothing: which thread took the work is between the user and the app, and a page that
			// named one knows it. The command names its thread, so it may say where the work went.
			if picks := slices.ContainsFunc(op.args, func(m member) bool { return right(m) == "pick" }); picks && bare(op.result) == reflect.TypeFor[pageapi.None]() {
				continue
			}
			r(v.decl, "the --json of %s is %s, and the page operation of that name gives %s; give that", v.name, v.json, op.result)
		}
	}
}

// readTwins finds one thing that is read under two names: a record that two reads give, of the
// page operations and the commands together. Who knows one of them would not find the other.
func readTwins(c contract, r report) {
	type read struct {
		decl
		name string
	}
	first := map[reflect.Type]read{}
	check := func(at decl, name string, t reflect.Type) {
		if t == nil || undeclared(t) != "" {
			return
		}
		t = bare(t)
		if t.Name() == "" || t == reflect.TypeFor[pageapi.None]() {
			return
		}
		a, ok := first[t]
		if !ok {
			first[t] = read{at, name}
			return
		}
		if a.name != name {
			r(at, "%s reads %s, and so does %s; give the two one name, or make one of them an argument of the other", name, t, a.name)
		}
	}
	for _, op := range c.operations {
		if op.read {
			check(op.decl, op.name, op.result)
		}
	}
	for _, v := range c.commands {
		if v.read {
			check(v.decl, v.name, v.json)
		}
	}
}

func bare(t reflect.Type) reflect.Type {
	if t.Kind() == reflect.Pointer {
		return t.Elem()
	}
	return t
}
