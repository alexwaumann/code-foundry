package command

// notifyLine is what thread.new says of its --notify subscription: who is woken, and
// until when.
func notifyLine(req CreateThreadParams) string {
	by := req.CreatedBy
	if req.NotifyRepeat {
		return by + " is woken each time it settles"
	}
	return by + " is woken when it settles, until the wake that says it finished; " + by + "'s next thread send --reply wanted to it subscribes again"
}
