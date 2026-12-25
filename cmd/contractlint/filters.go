package main

import (
	"reflect"
	"regexp"
	"slices"
	"strings"
)

// adds and narrows are how the doc of a yes/no begins that adds to a list what it leaves out, and
// of one that keeps only some. byCommas is a text that is several.
var (
	adds    = regexp.MustCompile(`^(Also|Include|Including)\b`)
	narrows = regexp.MustCompile(`^Only\b`)
	// listed is a text that takes several, and noneWord one of them that means none of them.
	listed   = regexp.MustCompile(`(?i)\bcommas?\b`)
	noneWord = regexp.MustCompile("\\bor `?none`?\\.?$")
	byCommas = regexp.MustCompile(`(?i)\bcomma-separated\b|\bseparated by commas\b`)
)

// filters holds the arguments of what gives a list to one meaning each. A yes/no is asked as the
// list's items are: true keeps those that are, false those that are not. What a list leaves out by
// itself is asked for with include or only, and all leaves nothing out.
func filters(c contract, r report) {
	check := func(at decl, call, dash string, arg member) {
		name := dash + arg.name
		switch {
		case arg.kind == text && dash == "" && byCommas.MatchString(arg.doc):
			r(at, "%s: %s is several in one text; make it a list", call, name)
		case arg.kind != yesNo || arg.name == "all":
		case split(arg.name)[0] == "only":
			r(at, "%s: %s is a filter of its own for only; give %s include and only", call, name, dash+join(split(arg.name)[1:], "-"))
		case adds.MatchString(arg.doc):
			r(at, "%s: %s adds what the list leaves out, and true reads as only those; give it include and only", call, name)
		case narrows.MatchString(arg.doc):
			r(at, "%s: %s does not say what false does; let true keep those that are and false the others, and say both", call, name)
		}
	}
	for _, op := range c.operations {
		if givesList(op.result) {
			for _, arg := range op.args {
				check(op.decl, op.name, "", arg)
			}
		}
	}
	for _, v := range c.commands {
		for _, a := range v.args {
			// A bare word is one text: another beside it could be meant as the id.
			if a.kind == text && !a.positional && byCommas.MatchString(a.doc) {
				r(v.decl, "%s: --%s is several in one text; make it Repeatable", v.name, a.name)
			}
		}
		if givesList(v.json) {
			for _, a := range v.args {
				// A page operation's flag is told of by the operation.
				if a.cliOnly || !slices.ContainsFunc(c.operations, func(op operation) bool { return op.name == v.name }) {
					check(v.decl, v.name, "--", a.member)
				}
			}
		}
	}
}

// emptyWords finds a word that stands for a list with nothing in it, where "" says so.
func emptyWords(c contract, r report) {
	for _, v := range c.commands {
		for _, a := range v.args {
			if a.kind == text && listed.MatchString(a.doc) && noneWord.MatchString(a.doc) {
				r(v.decl, "%s: --%s has a word for the empty list; set AllowEmpty, so that \"\" is it", v.name, a.name)
			}
		}
	}
}

// givesList reports a result that is a list, or that has one read in parts.
func givesList(t reflect.Type) bool {
	if t != nil && t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t == nil || t.Kind() != reflect.Struct {
		return t != nil && t.Kind() == reflect.Slice
	}
	return slices.ContainsFunc(reflect.VisibleFields(t), func(f reflect.StructField) bool {
		of := f.Type
		if of.Kind() == reflect.Pointer {
			of = of.Elem()
		}
		if of.Kind() != reflect.Struct {
			return f.Name == "Items"
		}
		_, has := of.FieldByName("Items")
		return has
	})
}

// negatives finds a yes/no named for its no: --off, --no-clone. Its =false says yes, and the yes
// has no name. no-<thing> beside the flag <thing> is another matter: it is a choice of nothing,
// where the other names the thing.
func negatives(c contract, r report) {
	check := func(at decl, call, dash string, arg member, beside func(name string) bool) {
		w := split(arg.name)
		if arg.kind != yesNo {
			return
		}
		switch rest := strings.Join(w[1:], "-"); {
		case len(w) == 1 && slices.Contains([]string{"off", "disable", "disabled", "without"}, w[0]):
			r(at, "%s: %s is a yes/no named for its no; name the yes, whose false says this", call, dash+arg.name)
		case len(w) > 1 && slices.Contains([]string{"no", "not", "without", "skip"}, w[0]) && !beside(rest):
			r(at, "%s: %s is a yes/no named for its no; name it %s, whose false says this", call, dash+arg.name, dash+rest)
		}
	}
	for _, op := range c.operations {
		for _, arg := range op.args {
			check(op.decl, op.name, "", arg, func(name string) bool {
				return slices.ContainsFunc(op.args, func(o member) bool { return besides(strings.Join(split(o.name), "-"), name) })
			})
		}
	}
	for _, v := range c.commands {
		for _, a := range v.args {
			check(v.decl, v.name, "--", a.member, func(name string) bool {
				return slices.ContainsFunc(v.args, func(o flagged) bool { return besides(o.name, name) })
			})
		}
	}
}

// besides says whether the argument other is what a no- flag is the no of: --no-project beside
// --project, or beside --projects, where it is "none of them" next to "these".
func besides(other, name string) bool {
	return other == name || other == name+"s"
}
