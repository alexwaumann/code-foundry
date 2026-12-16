package project

// Unwatched makes a store whose event stream delivers nothing, as one on a network volume:
// what the store knows, it was told or read by itself.
func (o Options) Unwatched() Options {
	o.streams = newFakeStream().source
	return o
}
