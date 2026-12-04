package thread

import (
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"
)

// File references in a prompt.
//
// The GUI composer sends a file tag as "@cf-file://<projectId>/<relative/path>": it
// cannot know the absolute path of a worktree the daemon has not created yet (a
// new-worktree or new-workspace thread). The token starts at "cf-file://" and ends at
// the next whitespace or the end of the prompt; <relative/path> is percent-encoded
// (the GUI encodes at least spaces and "%"), "/"-separated, relative to the project's
// checkout, with a trailing "/" for a directory. Create and Send rewrite every token once
// the thread's worktrees exist and before claude gets it: <projectId> names the thread's
// own project (its cwd) or another member of its project set, and the token becomes
// "<that member's worktree>/<decoded path>", so "@cf-file://r-1/src/a.ts" reaches
// claude as "@/Users/me/.../src/a.ts". A token whose project is not part of the thread,
// or whose path has a ".." segment, cannot be decoded, or decodes to a control
// character, becomes the relative path alone ("@src/a.ts") and is logged.
//
// A file tag with a line ends in "#L<line>" (the GUI encodes a "#" in a name as %23, so a
// bare "#" is always this suffix). Decoding leaves it as it is: "@cf-file://r-1/src/a.ts#L42"
// reaches claude as "@/Users/me/.../src/a.ts#L42", the form its @ mention reads a line from
// (docs/notes/file-search-5-text-mode.md).
//
// Claude Code reads an "@" mention up to the next whitespace, so a resolved path with
// whitespace in it (a spaced file name, or a checkout under a spaced folder) is written
// quoted after the "@", the form it reads as one mention: "@\"/Users/me/Work Stuff/app/my
// notes.md\"", a line suffix inside the quotes ("@\"/…/my notes.md#L42\"",
// docs/notes/fork-and-file-tag-fixes.md). A path with a '"' cannot be quoted and is left
// as it is; so is a token with no "@" before it (a path in prose) and a dropped one.

// fileRefScheme starts a file reference token.
const fileRefScheme = "cf-file://"

// rewriteFileRefs replaces every cf-file:// token in prompt with an absolute path in
// the worktree resolve returns for its project id (see the comment above). It also
// returns the tokens that could not be resolved, as written, for the caller to log.
// A token without a "/" after the project id is left alone.
func rewriteFileRefs(prompt string, resolve func(projectID string) (worktree string, ok bool)) (string, []string) {
	if !strings.Contains(prompt, fileRefScheme) {
		return prompt, nil
	}
	var b strings.Builder
	var dropped []string
	rest := prompt
	for {
		i := strings.Index(rest, fileRefScheme)
		if i < 0 {
			b.WriteString(rest)
			break
		}
		b.WriteString(rest[:i])
		mention := i > 0 && rest[i-1] == '@'
		tok := rest[i:]
		if end := strings.IndexFunc(tok, unicode.IsSpace); end >= 0 {
			tok = tok[:end]
		}
		rest = rest[i+len(tok):]

		projectID, raw, ok := strings.Cut(tok[len(fileRefScheme):], "/")
		if !ok || projectID == "" {
			b.WriteString(tok)
			continue
		}
		rel, safe := decodeRel(raw)
		var worktree string
		if safe {
			worktree, safe = resolve(projectID)
		}
		if !safe || worktree == "" {
			dropped = append(dropped, tok)
			b.WriteString(rel)
			continue
		}
		path := strings.TrimSuffix(worktree, "/") + "/" + rel
		if mention && strings.ContainsFunc(path, isJSSpace) && !strings.Contains(path, `"`) {
			path = `"` + path + `"`
		}
		b.WriteString(path)
	}
	return b.String(), dropped
}

// isJSSpace is JavaScript's \s, which Claude Code's unquoted mention stops at: Go's
// unicode.IsSpace and the byte order mark.
func isJSSpace(r rune) bool {
	return unicode.IsSpace(r) || r == '\uFEFF'
}

// decodeRel percent-decodes a token's relative path and reports whether it is safe to
// join to a worktree: decodable, no ".." segment, no control characters. Leading
// slashes are dropped. An unsafe path is returned decoded when it decodes to valid
// text without control characters, else as written.
func decodeRel(raw string) (string, bool) {
	rel, err := url.PathUnescape(raw)
	if err != nil || !utf8.ValidString(rel) || strings.ContainsFunc(rel, unicode.IsControl) {
		return strings.TrimLeft(raw, "/"), false
	}
	rel = strings.TrimLeft(rel, "/")
	for seg := range strings.SplitSeq(rel, "/") {
		if seg == ".." {
			return rel, false
		}
	}
	return rel, true
}

// stripFileRefs is prompt with every file reference reduced to its relative path, for
// text that is not claude's prompt (the namer's input).
func stripFileRefs(prompt string) string {
	out, _ := rewriteFileRefs(prompt, func(string) (string, bool) { return "", false })
	return out
}
