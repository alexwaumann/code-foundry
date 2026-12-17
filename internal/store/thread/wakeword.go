package thread

import "github.com/alexwaumann/code-foundry/internal/publicvalue"

// wakeWord is one of a closed set in a wake's JSON: a kind, a condition, a state. Threads and
// their scripts read the JSON, so it has the contract's words (publicvalue), whatever the store
// calls them: a subscription kept as checks_done wakes with checks-done.
type wakeWord string

// MarshalText is the word as the contract spells it.
func (w wakeWord) MarshalText() ([]byte, error) { return []byte(publicvalue.Word(w)), nil }

// optionalWord is s as a wakeWord that may be left out.
func optionalWord(s string) *wakeWord { return ptr(wakeWord(s)) }
