package command

import (
	"fmt"
	"slices"
	"strings"
)

// A call as a person writes it is the command's name and its arguments the way the CLI takes
// them: `pane.focus left`, `tab.rename --auto`, `thread.pin --pinned=false`. FormatCall gives
// each call one spelling, and ParseCall reads any, so that `pane.focus --direction left` in
// settings.toml is the same key.

// PositionalWord is an argument as TakesWord looks at it.
type PositionalWord struct {
	// Positional: it takes a bare word. Given: it has its value, so it takes none.
	Positional, Given bool
	// ID: it holds an id. Choices are an enum's values.
	ID      bool
	Choices []string
}

// TakesWord is the index of the argument that a bare word is for, -1 with none: the next
// positional one. Where that is an id and the word is a choice of a later one, it is that one's,
// so `pane focus left` and `pane focus p-3k2j7a9d` need no flags.
func TakesWord(args []PositionalWord, word string) int {
	next := slices.IndexFunc(args, func(a PositionalWord) bool { return a.Positional && !a.Given })
	if next < 0 || !args[next].ID {
		return next
	}
	for i := next + 1; i < len(args); i++ {
		if a := args[i]; a.Positional && !a.Given && slices.Contains(a.Choices, word) {
			return i
		}
	}
	return next
}

func positionalWords(specs []ArgSpec) []PositionalWord {
	out := make([]PositionalWord, len(specs))
	for i, s := range specs {
		out[i] = PositionalWord{Positional: s.Positional, ID: s.ID != NoID, Choices: s.Enum}
	}
	return out
}

// FormatCall is the one spelling of the call of name with args, which are the raw values: the
// positional arguments as words, then the others as flags, each in the order they are declared.
func FormatCall(name string, specs []ArgSpec, args map[string]string) string {
	words := positionalWords(specs)
	out := []string{name}
	var flags []string
	for i, s := range specs {
		v, ok := args[s.Name]
		if !ok {
			continue
		}
		if !strings.HasPrefix(v, "-") && TakesWord(words, v) == i {
			words[i].Given = true
			out = append(out, quoteWord(v))
			continue
		}
		words[i].Given = true
		switch {
		case s.Type == Bool && v == "true":
			flags = append(flags, "--"+s.Name)
		case s.Type == Bool:
			flags = append(flags, "--"+s.Name+"="+v)
		default:
			flags = append(flags, "--"+s.Name, quoteWord(v))
		}
	}
	return strings.Join(append(out, flags...), " ")
}

// CallName is the command's name in a written call.
func CallName(call string) string {
	name, _, _ := strings.Cut(strings.TrimSpace(call), " ")
	return name
}

// sameCall is call in the one spelling, or as it is when r cannot read it.
func (r *Registry) sameCall(call string) string {
	c, ok := r.Get(CallName(call))
	if !ok {
		return call
	}
	args, err := ParseCall(c.Args, call)
	if err != nil {
		return call
	}
	return FormatCall(c.Name, c.Args, args)
}

// ParseCall reads the arguments of a written call of a command that has specs.
func ParseCall(specs []ArgSpec, call string) (map[string]string, error) {
	tokens, err := SplitWords(call)
	if err != nil {
		return nil, err
	}
	words := positionalWords(specs)
	args := map[string]string{}
	set := func(i int, v string) error {
		s := specs[i]
		if _, twice := args[s.Name]; twice {
			return fmt.Errorf("--%s is given twice", s.Name)
		}
		if s.Type == Bool {
			b, err := s.parse(v)
			if err != nil {
				return fmt.Errorf("--%s: %w", s.Name, err)
			}
			v = fmt.Sprint(b)
		}
		if err := s.canonical(v); err != nil {
			return fmt.Errorf("--%s: %w", s.Name, err)
		}
		args[s.Name], words[i].Given = v, true
		return nil
	}
	for i := 1; i < len(tokens); i++ {
		tok := tokens[i]
		name, v, valued := strings.Cut(strings.TrimPrefix(tok, "--"), "=")
		if !strings.HasPrefix(tok, "--") {
			at := TakesWord(words, tok)
			if at < 0 {
				return nil, fmt.Errorf("nothing takes the word %q", tok)
			}
			if err := set(at, tok); err != nil {
				return nil, err
			}
			continue
		}
		at := slices.IndexFunc(specs, func(s ArgSpec) bool { return s.Name == name })
		switch {
		case at < 0:
			return nil, fmt.Errorf("unknown argument --%s", name)
		case valued:
		case specs[at].Type == Bool:
			v = "true"
		case i+1 < len(tokens):
			i++
			v = tokens[i]
		default:
			return nil, fmt.Errorf("--%s needs a value", name)
		}
		if err := set(at, v); err != nil {
			return nil, err
		}
	}
	return args, nil
}

// quoteWord is v as one word that SplitWords reads back.
func quoteWord(v string) string {
	if v != "" && !strings.ContainsAny(v, " \t\n\\'\"") {
		return v
	}
	return "'" + strings.ReplaceAll(v, "'", `'\''`) + "'"
}
