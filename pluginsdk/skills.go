package pluginsdk

import (
	"errors"
	"fmt"
	"path"
	"strings"
)

// validateSkillsDir checks Manifest.Skills: a folder of the package, below its top.
func validateSkillsDir(dir string) error {
	switch c := path.Clean(dir); {
	case strings.HasPrefix(dir, "/") || strings.HasPrefix(dir, "~"):
		return fmt.Errorf("%q must be relative to the package directory", dir)
	case c == ".." || strings.HasPrefix(c, "../"):
		return fmt.Errorf("%q leaves the package directory", dir)
	case c == ".":
		return errors.New("expected a folder of the package, such as skills")
	case strings.Contains(dir, `\`):
		return fmt.Errorf("%q: use / between folders", dir)
	}
	return nil
}
