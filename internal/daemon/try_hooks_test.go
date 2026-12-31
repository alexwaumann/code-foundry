//go:build !cftry

package daemon

import "testing"

// Only a try build (-tags cftry, try.go) has a stand-in GitHub or keeps plugin secrets in its
// home: a build without the tag, the released one, has neither.
func TestOnlyATryBuildHasStandIns(t *testing.T) {
	if tryGitHub != nil || trySecrets != nil || tryTrash != nil {
		t.Error("a build without the cftry tag sets the try's stand-ins: one of them is set by a file without //go:build cftry")
	}
}
