package model

import (
	"maps"
	"slices"
)

// Effort is one reasoning level: what `claude --effort` takes, and what the app shows for
// it. The app calls the setting "Reasoning"; ids, keys and flags keep "effort".
type Effort struct {
	Value, Label string
}

// efforts are the levels the app offers, lowest first: the composer's picker, the
// settings' threads.default_effort and ember.worker_effort, and every --effort arg read
// them. Claude Code also takes "max" (`claude --help`, Claude Code 2.1.294); the app no
// longer offers it (retiredEfforts).
var efforts = []Effort{
	{"low", "Low"},
	{"medium", "Medium"},
	{"high", "High"},
	{"xhigh", "Extra High"},
}

// retiredEfforts are levels the app offered once, each with the offered level that takes
// its place. As with retired models, a value saved while one was offered (a setting, a
// thread's effort, a draft's pick, a plugin's thread spec) reads as its replacement
// (CurrentEffort), and an --effort arg refuses one like any other unknown level. Keep
// entries; never map to another retired level.
var retiredEfforts = map[string]string{
	"max": "xhigh",
}

// EffortValues returns every offered level, lowest first.
func EffortValues() []string {
	out := make([]string, len(efforts))
	for i, e := range efforts {
		out[i] = e.Value
	}
	return out
}

// EffortLabels returns the display name of each level of values ("Extra High" for
// "xhigh"); a value the app does not offer is its own label.
func EffortLabels(values []string) []string {
	out := make([]string, len(values))
	for i, v := range values {
		out[i] = EffortLabel(v)
	}
	return out
}

// EffortLabel returns value's display name, or value itself when the app does not offer it.
func EffortLabel(value string) string {
	if i := slices.IndexFunc(efforts, func(e Effort) bool { return e.Value == value }); i >= 0 {
		return efforts[i].Label
	}
	return value
}

// KnownEffort reports whether value is an offered level.
func KnownEffort(value string) bool {
	return slices.ContainsFunc(efforts, func(e Effort) bool { return e.Value == value })
}

// CurrentEffort is value as the app uses it now: a retired level's replacement, else
// value itself (an offered level, "" for Claude's default, or anything else).
func CurrentEffort(value string) string {
	if r, ok := retiredEfforts[value]; ok {
		return r
	}
	return value
}

// RetiredEfforts returns a copy of the retired levels, each mapped to its replacement.
func RetiredEfforts() map[string]string {
	return maps.Clone(retiredEfforts)
}
