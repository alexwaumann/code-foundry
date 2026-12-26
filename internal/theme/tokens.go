package theme

import (
	"fmt"
	"slices"
)

// PageTokens are the CSS custom properties that a page may rely on: the contract of
// /cf/v1/theme.css, and of the same names in a plugin's page. docs/THEMES.md ("Names a page can
// rely on") lists them, the code-foundry skill's reference/rendering.md prints them, and tests hold both to this list, and
// what the bundled plugins, the examples and the skills use to it.
//
// The stylesheet has more: the other slots (the app's own chrome, sidebar and messages, the
// terminal's foreground, cursor and selection), the component names of shadcn (--card,
// --primary) and the radii. They stay served, so
// that a page which uses one does not break, but they are internal: slots have been retired
// before (retiredSlots). A name that a page needs moves here, and none leaves.
var PageTokens = []TokenGroup{
	{"Surfaces", []string{"--cf-canvas", "--cf-surface", "--cf-surface-raised", "--cf-surface-overlay", "--cf-surface-sunken",
		"--cf-border", "--cf-border-strong", "--cf-divider"}},
	{"Text", []string{"--cf-text", "--cf-text-muted", "--cf-text-secondary", "--cf-placeholder", "--cf-icon-muted", "--cf-link"}},
	{"Controls", []string{"--cf-accent", "--cf-accent-foreground", "--cf-accent-surface", "--cf-accent-surface-foreground",
		"--cf-focus", "--cf-input", "--cf-control", "--cf-control-hover", "--cf-control-active", "--cf-selection"}},
	{"Status", status("success", "warning", "error", "info", "highlight")},
	{"Code and quotes", []string{"--cf-code-background", "--cf-code-foreground", "--cf-quote-border",
		"--syn-fg", "--syn-kw", "--syn-fn", "--syn-type", "--syn-str", "--syn-num", "--syn-com"}},
	{"Diff", []string{"--cf-diff-addition", "--cf-diff-addition-surface", "--cf-diff-deletion", "--cf-diff-deletion-surface", "--cf-diff-modified"}},
	{"Charts", []string{"--cf-chart-1", "--cf-chart-2", "--cf-chart-3", "--cf-chart-4", "--cf-chart-5", "--cf-chart-6"}},
	{"Fonts", []string{"--font-sans", "--font-mono"}},
	// The sixteen of the terminal standard, which every theme has: for a log's or a command's coloured text.
	{"Terminal output", terminalANSI()},
}

// TokenGroup is what some of them are for.
type TokenGroup struct {
	Name   string
	Tokens []string
}

// status is each tone's four: the fill, text in it, its tint, and text on the fill.
func status(tones ...string) []string {
	var out []string
	for _, t := range tones {
		out = append(out, "--cf-"+t, "--cf-"+t+"-text", "--cf-"+t+"-surface", "--cf-"+t+"-foreground")
	}
	return out
}

// terminalANSI are --terminal-ansi-0 to --terminal-ansi-15.
func terminalANSI() []string {
	out := make([]string, 16)
	for i := range out {
		out[i] = fmt.Sprintf("--terminal-ansi-%d", i)
	}
	return out
}

// IsPageToken says whether name is one of PageTokens.
func IsPageToken(name string) bool {
	return slices.ContainsFunc(PageTokens, func(g TokenGroup) bool { return slices.Contains(g.Tokens, name) })
}
