package thread

// A message's references: a composer tag that names something (another thread, an artifact) reaches
// the daemon as a bracketed line, which is completed on send with what the thread needs to know of
// it. Each kind of reference registers its rewrite (registerRefs) in a file of its own, so that a new
// kind adds a file instead of a case to the places that send.

// refRewrite completes the references of its kind in prompt, the message to thread id. composer is
// the GUI composer's text with its tag tokens, "" for a message from the CLI or a thread.
type refRewrite func(m *Manager, id, prompt, composer string) string

// refRewrites are the kinds of reference, in the order they registered.
var refRewrites []refRewrite

// registerRefs adds a kind of reference. It is called from init.
func registerRefs(f refRewrite) { refRewrites = append(refRewrites, f) }

// rewriteRefs completes every kind of reference in prompt, a message to thread id.
func (m *Manager) rewriteRefs(id, prompt, composer string) string {
	for _, f := range refRewrites {
		prompt = f(m, id, prompt, composer)
	}
	return prompt
}
