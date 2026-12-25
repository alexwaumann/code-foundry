//go:build !darwin || !cgo

package netpath

// startPath has no network path to follow in a build without macOS's Network framework: the
// state stays Unknown.
func startPath(func(State)) (stop func()) { return func() {} }
