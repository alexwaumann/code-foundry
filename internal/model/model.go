// Package model is the one list of Claude models the app offers: the composer's model
// picker, the settings page's "Default model", and thread.new's --model all read it.
// Update the list here when Claude Code's models change; nothing else hardcodes them.
//
// Pricing (internal/pricing) is a different concern: it keys on the canonical ids Claude
// writes to transcripts, not on what is passed to --model.
package model

import (
	"maps"
	"slices"
)

// Model is one choice.
type Model struct {
	// Value is passed to `claude --model`: a pinned id with the 1M context suffix
	// ("claude-opus-5-5[1m]").
	Value string
	// Label is what the app shows.
	Label string
	// ContextWindow is the model's context window in tokens with Value's suffix (what
	// Thread.context_window publishes beside context_tokens); 0 when unknown.
	ContextWindow int64
}

// registry is in display order: per family, newest first. Every entry asks for the 1M
// context window; on models where 1M is already the default the suffix is accepted and
// changes nothing. There are no family aliases: an alias resolves to whatever the
// account's default is, which may not be the 1M variant.
//
// An entry may be listed before managed settings offer it (Haiku 5.5), so it shows up
// without an app update; until then picking it fails at thread start. Edit this list to
// add models; to retire one, move it to retired with its replacement.
//
// Context windows are Anthropic's published ones (the models overview, as of 2026-10).
var registry = []Model{
	{"claude-opus-5-5[1m]", "Opus 5.5", oneM},
	{"claude-sonnet-5-5[1m]", "Sonnet 5.5", oneM},
	{"claude-haiku-5-5[1m]", "Haiku 5.5", oneM},
}

const oneM = 1_000_000

// retired are models the registry listed once, each with the listed model that takes its
// place: the newest of its family, except Haiku 4.5, which goes to Sonnet 5.5 and not
// Haiku 5.5 because some users' setups cannot run Haiku 5.5 yet. A value saved while one
// was listed (a setting, a thread's model, a draft's pick) reads as its replacement
// (Current); thread.new's --model refuses one like any other unknown model. Keep
// entries: a saved value may outlive many releases. Never map to another retired model.
//
// claude-4.5-haiku[1m] was the id a Bedrock setup accepts (claude-haiku-4-5 is refused
// there); its window was 200K with or without the suffix.
var retired = map[string]string{
	"claude-opus-4-8[1m]":   "claude-opus-5-5[1m]",
	"claude-opus-4-7[1m]":   "claude-opus-5-5[1m]",
	"claude-sonnet-5[1m]":   "claude-sonnet-5-5[1m]",
	"claude-sonnet-4-6[1m]": "claude-sonnet-5-5[1m]",
	"claude-4.5-haiku[1m]":  "claude-sonnet-5-5[1m]",
}

// Default is the model for new threads when the settings do not pick one.
const Default = "claude-sonnet-5-5[1m]"

// UtilityDefault is the model of Code Foundry's own small claude -p jobs (naming a
// thread, naming a branch, the agent search) when the settings (models.utility) do not
// pick one.
const UtilityDefault = "claude-sonnet-5-5[1m]"

// EmberDefault is the model of the resident agent Ember when the settings
// (ember.model) do not pick one.
const EmberDefault = "claude-opus-5-5[1m]"

// EmberWorkersDefault is the comma-separated models Ember's worker threads alternate
// between when the settings (ember.worker_models) do not pick them.
const EmberWorkersDefault = "claude-opus-5-5[1m]"

// Values returns every Value in display order.
func Values() []string {
	out := make([]string, len(registry))
	for i, m := range registry {
		out[i] = m.Value
	}
	return out
}

// Labels returns every Label, parallel to Values.
func Labels() []string {
	out := make([]string, len(registry))
	for i, m := range registry {
		out[i] = m.Label
	}
	return out
}

// Known reports whether value is in the registry.
func Known(value string) bool {
	return slices.ContainsFunc(registry, func(m Model) bool { return m.Value == value })
}

// Current is value as the app uses it now: a retired model's replacement, else value
// itself (a listed model, "", or any other full model name).
func Current(value string) string {
	if r, ok := retired[value]; ok {
		return r
	}
	return value
}

// Retired returns a copy of the retired models, each mapped to its replacement.
func Retired() map[string]string {
	return maps.Clone(retired)
}

// Label returns value's label, or value itself when the registry does not list it (the
// ThreadService API accepts any full model name).
func Label(value string) string {
	for _, m := range registry {
		if m.Value == value {
			return m.Label
		}
	}
	return value
}

// ContextWindow returns value's context window in tokens, or 0 when the registry does
// not list it (an alias, a full name the API accepted, claude's default).
func ContextWindow(value string) int64 {
	for _, m := range registry {
		if m.Value == value {
			return m.ContextWindow
		}
	}
	return 0
}
