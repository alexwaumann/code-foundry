//go:build !darwin

package fsx

import "os"

// openedPath is where f is, where the system does not say: where it was opened.
func openedPath(_ *os.File, real string) (string, error) { return real, nil }
