package artifact

import "slices"

// Ember's artifacts. Ember's chat is for Ember, the window and the user's own terminal, and so is
// what it makes there: an artifact that only Ember's thread links, and that nobody saved, says what
// was talked about. Private is that rule; KeptFrom applies it to who asks. The commands and the
// pages' reads (internal/command, internal/pageop) answer another thread, a page or a plugin for
// such an artifact as for one that does not exist, and leave Ember out of the links they show of
// any other (Shown).

// Who is who asks about an artifact.
type Who struct {
	// User: the window or the user's own terminal, which see every artifact.
	User bool
	// Thread is the thread whose Claude asks; "" for a page or a plugin, which are never Ember.
	Thread string
}

// Private reports whether a is Ember's alone: not saved, linked by a thread, and by none that is
// not a resident one (Ember's chat). resident tells those threads.
func Private(a *Artifact, resident func(thread string) bool) bool {
	if a.Saved {
		return false
	}
	links := a.Threads()
	return len(links) > 0 && !slices.ContainsFunc(links, func(l Link) bool { return !resident(l.ThreadID) })
}

// KeptFrom reports whether who may not know of a: it is private, and who is neither the user nor
// the thread that links it.
func KeptFrom(a *Artifact, who Who, resident func(thread string) bool) bool {
	return !who.User && Private(a, resident) && !(who.Thread != "" && a.LinkedBy(who.Thread))
}

// Shown is a as who sees it: without the links of a resident thread, and without its name on the
// versions that its turns made, unless who is the user or that thread. a is not changed.
func Shown(a *Artifact, who Who, resident func(thread string) bool) *Artifact {
	hidden := func(id string) bool { return !who.User && id != "" && id != who.Thread && resident(id) }
	if !slices.ContainsFunc(a.Links, func(l Link) bool { return hidden(l.ThreadID) }) &&
		!slices.ContainsFunc(a.Versions, func(v Version) bool { return hidden(v.ThreadID) }) {
		return a
	}
	c := a.clone()
	c.Links = slices.DeleteFunc(c.Links, func(l Link) bool { return hidden(l.ThreadID) })
	for i, v := range c.Versions {
		if hidden(v.ThreadID) {
			c.Versions[i].ThreadID = ""
		}
	}
	return c
}

// KeptFrom is the rule of KeptFrom with the store's threads.
func (s *Store) KeptFrom(a *Artifact, who Who) bool { return KeptFrom(a, who, s.Resident) }

// Shown is the rule of Shown with the store's threads.
func (s *Store) Shown(a *Artifact, who Who) *Artifact { return Shown(a, who, s.Resident) }

// Resident reports whether thread id is a resident thread (Ember's chat), which sees its own
// artifacts as the user does.
func (s *Store) Resident(id string) bool {
	if s.o.Thread == nil {
		return false
	}
	t, ok := s.o.Thread(id)
	return ok && t.Resident
}

// NotFound is the error for an artifact that is not there, or that is kept from who asks.
func NotFound(id string) error { return unknown(id) }
