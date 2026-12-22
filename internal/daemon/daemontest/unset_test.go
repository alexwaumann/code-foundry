package daemontest

import "github.com/alexwaumann/code-foundry/internal/publicrecord"

// Every record these tests read is held to "a value that is not set is left out".
func init() { publicrecord.RefuseUnset = true }
