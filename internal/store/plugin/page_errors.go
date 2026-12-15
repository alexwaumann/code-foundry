package plugin

import (
	"slices"
	"strings"
	"unicode"
)

// What a page did not catch. Only the app runs pages, so the app reports this. It goes to
// the plugin's log and stays on the instance for as long as the app shows that document.

const (
	maxPageErrors    = 6
	maxPageErrorText = 600
	// maxPageErrorLines bounds the log lines of one document: a page can fail in a loop.
	maxPageErrorLines = 20
)

// PageError is one error that a page did not catch, as the app reported it.
type PageError struct {
	// Message is one line of plain text, with the file and line where they are known.
	Message string
	// Failed: it ended the page.
	Failed bool
	// Count is how often it happened since the page loaded.
	Count int
}

// ReportPageErrors implements Surfaces: errs replaces what is known of the document that the
// app shows for instance. None is a document that has just been opened.
func (m *Manager) ReportPageErrors(instance, binding string, version uint64, errs []PageError) error {
	in := m.surf.lookup(instance)
	if in == nil {
		return staleVersionError{}
	}
	if len(errs) > maxPageErrors {
		errs = errs[len(errs)-maxPageErrors:]
	}
	var clean []PageError
	for _, e := range errs {
		if e.Message = plainLine(e.Message, maxPageErrorText); e.Message != "" {
			e.Count = max(e.Count, 1)
			clean = append(clean, e)
		}
	}
	in.mu.Lock()
	// The version of an executable's view is its model's, which moves on under one document.
	if binding == "" || binding != in.page.id() || !in.shownLocked() || (in.frontend != nil && version != in.version) {
		in.mu.Unlock()
		return staleVersionError{}
	}
	var lines []string
	for _, e := range clean {
		known := slices.ContainsFunc(in.pageErrors, func(o PageError) bool { return o.Message == e.Message && o.Failed == e.Failed })
		if !known && in.pageErrorLines < maxPageErrorLines {
			in.pageErrorLines++
			lines = append(lines, e.Message)
			if e.Failed {
				lines[len(lines)-1] = "failed: " + e.Message
			}
		}
	}
	if len(clean) == 0 {
		in.pageErrorLines = 0
	}
	if !slices.Equal(clean, in.pageErrors) {
		in.pageErrors = clean
		in.stateSeq++
		in.wakeLocked()
	}
	in.mu.Unlock()
	for _, line := range lines {
		m.surfLog(in.plugin, "page %s %s", in.key, line)
	}
	return nil
}

// LogPageShot puts why a page could not be drawn for a screenshot into its plugin's log.
func (m *Manager) LogPageShot(plugin, surface, why string) {
	m.surfLog(plugin, "screenshot of %s/%s failed: %s", plugin, surface, plainLine(why, maxPageErrorText))
}

// forgetPageErrorsLocked drops what was reported of a document that is gone. in.mu held.
func (in *instance) forgetPageErrorsLocked() {
	in.pageErrors, in.pageErrorLines = nil, 0
}

// shownLocked reports whether a window may show the instance: one that only the CLI looks at
// has no document. in.mu held.
func (in *instance) shownLocked() bool {
	for w := range in.watchers {
		if !w.headless {
			return true
		}
	}
	return false
}

// plainLine is untrusted text as one line for a log and a terminal: no control or format
// characters (escape sequences, line breaks, direction marks), at most n bytes.
func plainLine(s string, n int) string {
	s = strings.ToValidUTF8(truncateUTF8(s, 4*n), "")
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || unicode.IsSpace(r) {
			return ' '
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	if cut := truncateUTF8(s, n); cut != s {
		return strings.TrimSpace(cut) + "…"
	}
	return s
}
