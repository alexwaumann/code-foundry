package command

// A thread is named by --thread, everywhere: given, or the active one, which in a thread is its
// own. A verb that can act on several takes it again, or a list (threadsArg).

// threadArg is the thread a verb acts on.
func threadArg() ArgSpec {
	return ArgSpec{Name: "thread", Type: String, Required: true, Context: ContextThread, ID: ThreadID,
		Description: "The thread (default: the active one; in a thread, your own)" + IDHelp}
}

// threadsArg is threadArg for a verb that acts on several threads: given more than once, or
// separated by commas, as bare words too. It acts on each, past one that fails, and exits 1 then
// (eachThread).
func threadsArg() ArgSpec {
	s := threadArg()
	s.Positional, s.IDList, s.Repeatable = true, true, true
	s.Description = "The threads, one or several (default: the active one; in a thread, your own); exit 1 if one fails" + IDHelp
	return s
}

// threadsOf are the threads that threadsArg names: one at least, as Invoke checked it.
func threadsOf(a Args) []string { return splitList(a.String("thread")) }
