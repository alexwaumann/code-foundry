package pluginsdk

import (
	"errors"
	"fmt"
	"path"
	"regexp"
	"strings"
)

// Limits on a plugin's skills (Manifest.Skills).
const (
	// MaxSkills is how many skills one plugin may teach. Every thread carries each one's
	// name and description, so a plugin keeps to the few an agent needs.
	MaxSkills = 10
	// MaxSkillDescription bounds a SKILL.md's description, in characters: what a thread
	// reads to decide when to load the skill, said in a sentence or two.
	MaxSkillDescription = 500
	// MaxSkillName is Claude Code's limit on a skill's name.
	MaxSkillName = 64
)

var (
	// skillNamePattern is Claude Code's rule for a skill's name: lower-case letters,
	// digits and single hyphens between them.
	skillNamePattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)
	// reservedSkillWords may not be part of a skill's name (Claude's own rule).
	reservedSkillWords = []string{"anthropic", "claude"}
)

// SkillName is what the host calls the skill in folder of the skills folder of the
// plugin called plugin: a folder named like the plugin is /<plugin>, any other
// /<plugin>-<folder>. Two plugins can still come to one name (gh with actions-logs, gh-actions
// with logs): the first by the plugin's name has it, and the other's skill is left out, with an
// issue on that plugin.
func SkillName(plugin, folder string) string {
	if folder == plugin {
		return plugin
	}
	return plugin + "-" + folder
}

// CheckSkillName says what is wrong with name as a Claude Code skill's name, nil if
// nothing: at most MaxSkillName characters, lower-case letters, digits and single
// hyphens, and neither "anthropic" nor "claude" in it.
func CheckSkillName(name string) error {
	switch {
	case len(name) > MaxSkillName:
		return fmt.Errorf("%q is longer than %d characters", name, MaxSkillName)
	case !skillNamePattern.MatchString(name):
		return fmt.Errorf("%q has to be lower-case letters, digits and single hyphens", name)
	}
	for _, w := range reservedSkillWords {
		if strings.Contains(name, w) {
			return fmt.Errorf("%q contains %q, which a skill's name may not", name, w)
		}
	}
	return nil
}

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
