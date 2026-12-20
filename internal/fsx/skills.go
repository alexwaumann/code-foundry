package fsx

import (
	"cmp"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"
)

// PluginSkillMarker is the file in a skill folder that a plugin's skill was copied into
// (internal/pluginskills). The skills install keeps those folders: the plugin store owns
// them. It lives here so both can name it without importing each other.
const PluginSkillMarker = ".code-foundry-plugin"

// Skills and slash commands for the composer's "/" completion
// (FilesystemService.ListSkills).

// Skill is one skill or command Claude Code would offer after "/".
type Skill struct {
	// Name is the skill's directory name or the command file's stem.
	Name string
	// Description is the frontmatter's description, else (commands only) the first
	// non-empty line that is not a heading. May be empty.
	Description string
	// Path is the absolute path of the SKILL.md or command file.
	Path string
	// Hidden is a SKILL.md with "user-invocable: false": Claude loads it by itself, and does
	// not offer it after "/".
	Hidden bool
}

// maxDescription bounds a description, in runes.
const maxDescription = 300

// maxSkillHead is how much of a skill or command file is read for its description.
const maxSkillHead = 64 << 10

// ReadSkills lists the skills and commands under claudeDir (a checkout's or the
// home's .claude directory), sorted by name, then path: skills/<name>/SKILL.md, and
// the commands/*.md files (in every subdirectory of commands when nested). A missing
// directory yields nothing; unreadable entries are skipped and logged at debug.
func ReadSkills(claudeDir string, nested bool, log *slog.Logger) []Skill {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	var out []Skill
	skillsDir := filepath.Join(claudeDir, "skills")
	if ents, err := os.ReadDir(skillsDir); err == nil {
		for _, e := range ents {
			p := filepath.Join(skillsDir, e.Name(), "SKILL.md")
			fi, err := os.Stat(p) // the skill directory may be a symlink
			if err != nil || !fi.Mode().IsRegular() {
				if err != nil && !os.IsNotExist(err) {
					log.Debug("skill skipped", "path", p, "err", err)
				}
				continue
			}
			head, err := readHead(p)
			if err != nil {
				log.Debug("skill skipped", "path", p, "err", err)
				continue
			}
			out = append(out, Skill{Name: e.Name(), Description: SkillDescription(head, false), Path: p, Hidden: notUserInvocable(head)})
		}
	} else if !os.IsNotExist(err) {
		log.Debug("skills directory skipped", "path", skillsDir, "err", err)
	}

	cmdDir := filepath.Join(claudeDir, "commands")
	// WalkDir does not follow a root that is a symlink (a commands directory kept in a
	// dotfiles checkout): walk its target and report the paths under cmdDir.
	root := cmdDir
	if real, err := filepath.EvalSymlinks(cmdDir); err == nil {
		root = real
	}
	walk := func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			if !os.IsNotExist(err) {
				log.Debug("command skipped", "path", p, "err", err)
			}
			if d != nil && d.IsDir() && p != root {
				return fs.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			if p != root && !nested {
				return fs.SkipDir
			}
			return nil
		}
		if !strings.EqualFold(filepath.Ext(p), ".md") {
			return nil
		}
		if fi, err := os.Stat(p); err != nil || !fi.Mode().IsRegular() {
			return nil
		}
		head, err := readHead(p)
		if err != nil {
			log.Debug("command skipped", "path", p, "err", err)
			return nil
		}
		name := strings.TrimSuffix(d.Name(), filepath.Ext(d.Name()))
		if rel, err := filepath.Rel(root, p); err == nil {
			p = filepath.Join(cmdDir, rel)
		}
		out = append(out, Skill{Name: name, Description: SkillDescription(head, true), Path: p})
		return nil
	}
	_ = filepath.WalkDir(root, walk) // walk never returns an error itself

	slices.SortFunc(out, func(a, b Skill) int {
		return cmp.Or(cmp.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)), cmp.Compare(a.Path, b.Path))
	})
	return out
}

// readHead reads the head of a skill or command file, which has its frontmatter.
func readHead(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	head, err := io.ReadAll(io.LimitReader(f, maxSkillHead))
	if err != nil {
		return "", err
	}
	return string(head), nil
}

// notUserInvocable reports whether a SKILL.md's frontmatter says "user-invocable: false".
func notUserInvocable(text string) bool {
	return slices.ContainsFunc(frontmatter(text), func(l string) bool {
		v, ok := strings.CutPrefix(l, "user-invocable:")
		return ok && strings.TrimSpace(v) == "false"
	})
}

// frontmatter is the lines of a SKILL.md's YAML frontmatter, nil when it has none.
func frontmatter(text string) []string {
	text = strings.TrimPrefix(text, "\xef\xbb\xbf")
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	if len(lines) == 0 || strings.TrimSpace(lines[0]) != "---" {
		return nil
	}
	end := slices.IndexFunc(lines[1:], func(l string) bool { return strings.TrimSpace(l) == "---" })
	if end < 0 {
		return nil
	}
	return lines[1 : end+1]
}

// SkillDescription extracts a description from a SKILL.md or command file's text: the
// YAML frontmatter's description (plain, quoted, or a folded/literal block joined on
// one line). Without one, a command (command true) falls back to its first non-empty
// body line that is not a heading. The result is one line, at most 300 runes.
func SkillDescription(text string, command bool) string {
	text = strings.TrimPrefix(text, "\xef\xbb\xbf") // a UTF-8 byte order mark
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	body := lines
	if len(lines) > 0 && strings.TrimSpace(lines[0]) == "---" {
		end := slices.IndexFunc(lines[1:], func(l string) bool { return strings.TrimSpace(l) == "---" })
		if end >= 0 {
			front := lines[1 : end+1]
			body = lines[end+2:]
			if d, ok := frontmatterDescription(front); ok {
				return clip(d)
			}
		}
	}
	if !command {
		return ""
	}
	for _, l := range body {
		l = strings.TrimSpace(l)
		if l == "" || strings.HasPrefix(l, "#") {
			continue
		}
		return clip(l)
	}
	return ""
}

// FrontmatterDescription is the description in a SKILL.md's YAML frontmatter as
// SkillDescription reads it, whole: on one line, but not cut short. "" when there is none.
func FrontmatterDescription(text string) string {
	d, _ := frontmatterDescription(frontmatter(text))
	return strings.Join(strings.Fields(d), " ")
}

// frontmatterDescription finds the top-level "description:" key in YAML lines.
func frontmatterDescription(front []string) (string, bool) {
	for i, l := range front {
		v, ok := strings.CutPrefix(l, "description:")
		if !ok {
			continue
		}
		v = strings.TrimSpace(v)
		if v == "" || strings.HasPrefix(v, ">") || strings.HasPrefix(v, "|") {
			// A block scalar (or a value on the next lines): the indented lines below.
			var parts []string
			for _, next := range front[i+1:] {
				if next != "" && next[0] != ' ' && next[0] != '\t' {
					break
				}
				if t := strings.TrimSpace(next); t != "" {
					parts = append(parts, t)
				}
			}
			return strings.Join(parts, " "), true
		}
		if len(v) >= 2 && (v[0] == '"' && v[len(v)-1] == '"' || v[0] == '\'' && v[len(v)-1] == '\'') {
			v = v[1 : len(v)-1]
		}
		return v, true
	}
	return "", false
}

// clip collapses whitespace and bounds s to maxDescription runes.
func clip(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) <= maxDescription {
		return s
	}
	r := []rune(s)
	return string(r[:maxDescription-1]) + "…"
}
