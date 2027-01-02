package command

// Absences knows why some commands are not in the registry: those of a plugin that is
// installed but not running (disabled, or made for another Code Foundry), whose commands are
// registered only while it runs. WhyAbsent is "" for a name it knows nothing of, which stays an
// unknown command.
type Absences interface {
	WhyAbsent(name string) string
}

// AbsentError is Invoke's failure for a command that is not registered but whose owner says
// why, in words that say what to do: "Hello is disabled: enable it in Settings → Plugins". It
// matches ErrUnavailable, not ErrUnknownCommand: the name is right, and it runs once the user
// has done what the words say, or once the plugin has started again. A page gets the code
// unavailable, the CLI exits 1 with the words, as for a plugin that is installed and down.
//
// With Internal it is the refusal of a command that is registered but not the caller's to call
// (Command.Internal): that one matches ErrNotApplicable, since the same caller is always refused.
type AbsentError struct {
	Name, Why string
	Internal  bool
}

func (e *AbsentError) Error() string { return e.Why }

func (e *AbsentError) Unwrap() error {
	if e.Internal {
		return ErrNotApplicable
	}
	return ErrUnavailable
}

// SetAbsences sets who Invoke and WhyAbsent ask about a name that is not registered.
func (r *Registry) SetAbsences(a Absences) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.absences = a
}

// WhyAbsent is why the command called name is not registered, or is not a caller's to run
// (Internal); "" when it is anybody's or when nothing knows. Invoke and command.list by name
// say it, which the CLI and a page's bridge read for a name that is not in the list they resolve
// names against.
func (r *Registry) WhyAbsent(name string) string {
	r.mu.RLock()
	c, ok := r.cmds[name]
	a := r.absences
	r.mu.RUnlock()
	if ok {
		return c.Internal.refusal(name)
	}
	if a == nil {
		return ""
	}
	return a.WhyAbsent(name)
}
