package projecttest

// TouchNow records "TouchNow <path>".
func (f *Fake) TouchNow(path string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Calls = append(f.Calls, "TouchNow "+path)
}
