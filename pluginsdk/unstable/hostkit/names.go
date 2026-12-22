package hostkit

import (
	"regexp"
	"slices"
	"strings"
)

// maxName is how long a name may be, in characters (ValidName).
const maxName = 64

// NameRule is ValidName in words.
const NameRule = "must be lower-case letters, digits and single hyphens, a letter first, at most 64 characters"

var namePattern = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`)

// ValidName is the one rule for a name in the protocol, the plugin's own as well as that of a
// surface, an argument, a wake source, a page, its actions and its requests: lower-case letters
// and digits, a letter first, with single hyphens between, at most maxName characters. A
// command's name is one or more of them with dots between.
func ValidName(name string) bool { return len(name) <= maxName && namePattern.MatchString(name) }

// ValidOperation says whether name may be that of a page, or of one of its actions or requests:
// what starts with cf- is the host's.
func ValidOperation(name string) bool { return ValidName(name) && !strings.HasPrefix(name, "cf-") }

// ReservedNames are names no plugin can have: a plugin's commands stand beside the host's own
// plugin.* verbs (plugin.<name>.<command>), and its facts beside the host's in a when clause
// (<name>.<key>). Those that the host does not use yet are kept for it, since taking one later
// would take over a plugin's commands or facts.
func ReservedNames() []string { return slices.Clone(reservedNames) }

// ReservedName says whether name is one of ReservedNames.
func ReservedName(name string) bool { return slices.Contains(reservedNames, name) }

var reservedNames = []string{
	// The host's plugin.* verbs.
	"list", "show", "install", "uninstall", "enable", "disable", "restart", "logs", "dev",
	"reload", "surface", "act", "secrets", "update", "environment", "browse", "wakes", "new",
	"skills", "menu", "open", "copy",
	// Verbs it may get.
	"registry", "registries", "settings", "data", "trust", "get", "cache", "check", "publish",
	"build", "test", "search", "status", "info", "config", "threads", "terminals",
	// The first part of the host's facts.
	"thread", "project", "workspace", "pr",
	// Those it may get.
	"terminal", "repo", "git", "app", "file", "ember", "view", "page", "tab", "pane", "space",
	"worktree", "action", "host", "plugin", "code-foundry",
}

// ReservedArgNames are the CLI flags that every command has, and those it may get. A command's
// arg may not use them (ReservedArgName).
func ReservedArgNames() []string { return slices.Clone(reservedArgNames) }

// ReservedArgName says whether a command's arg may not be called name: one of ReservedArgNames,
// or one that starts as the flags that say what the caller is looking at (--context-thread).
func ReservedArgName(name string) bool {
	return slices.Contains(reservedArgNames, name) || strings.HasPrefix(name, "context-")
}

var reservedArgNames = []string{
	"json", "help", "h", "yes",
	"format", "quiet", "verbose", "version", "timeout", "no-input", "no-color",
}

var assetPart = regexp.MustCompile(`^[A-Za-z0-9_@-][A-Za-z0-9_@.-]*$`)

// AssetPath says whether name can be a file of the package that its pages load: below ui/, and
// spelled alike on disk, in the manifest and in the document, so without URL escapes, dot
// components and hidden files.
func AssetPath(name string) bool {
	if !strings.HasPrefix(name, "ui/") || len(name) > 512 {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if !assetPart.MatchString(part) {
			return false
		}
	}
	return true
}
