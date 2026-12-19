// Package pluginskills reads the skills a plugin's package ships (pluginsdk.Manifest.Skills)
// and keeps copies of the wanted ones in the skills folder every thread's claude loads
// (paths.Paths.Claude's .claude/skills, beside the daemon's own: internal/skills). The plugin
// store decides which are wanted; this package only reads, names, checks and copies.
package pluginskills

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/alexwaumann/code-foundry/internal/fsx"
	"github.com/alexwaumann/code-foundry/pluginsdk"
)

// SkillFile is the file that makes a folder a skill.
const SkillFile = "SKILL.md"

// Limits on one skill's folder: a skill is instructions, not a place for data.
const (
	maxFiles = 100
	maxBytes = 1 << 20
	// maxDepth is how deep its folders go below the skill's own.
	maxDepth = 4
)

// Skill is one skill of a plugin's package.
type Skill struct {
	// Folder is its folder in the package's skills folder.
	Folder string
	// Name is what threads call it (pluginsdk.SkillName), without the slash.
	Name string
	// Description is its SKILL.md's, on one line.
	Description string
}

// Read lists the skills in the folder dir (Manifest.Skills) of the package fsys of the
// plugin called plugin, sorted by name, and what is wrong with the others: a missing
// folder, a folder without SKILL.md or with a bad one, a name Claude Code refuses, more than
// pluginsdk.MaxSkills, a folder too big to copy. A skill with a problem is left out; the
// rest are read.
func Read(fsys fs.FS, dir, plugin string) ([]Skill, []string) {
	dir = path.Clean(dir)
	ents, err := fs.ReadDir(fsys, dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, []string{fmt.Sprintf("skills: the folder %s is not in the package", dir)}
		}
		return nil, []string{fmt.Sprintf("skills: %s: %v", dir, cleanErr(err))}
	}
	var out []Skill
	var issues []string
	for _, e := range ents {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		at := path.Join(dir, e.Name())
		s, err := readSkill(fsys, at, plugin, e.Name())
		if err != nil {
			issues = append(issues, fmt.Sprintf("skills: %s: %v", at, err))
			continue
		}
		out = append(out, s)
	}
	if len(out) > pluginsdk.MaxSkills {
		issues = append(issues, fmt.Sprintf("skills: more than %d skills; only the first %d by folder name are used", pluginsdk.MaxSkills, pluginsdk.MaxSkills))
		out = out[:pluginsdk.MaxSkills]
	}
	slices.SortFunc(out, func(a, b Skill) int { return strings.Compare(a.Name, b.Name) })
	if len(out) == 0 && len(issues) == 0 {
		issues = append(issues, fmt.Sprintf("skills: %s has no folder with a %s", dir, SkillFile))
	}
	return out, issues
}

// readSkill reads and checks the skill in the folder at.
func readSkill(fsys fs.FS, at, plugin, folder string) (Skill, error) {
	name := pluginsdk.SkillName(plugin, folder)
	if err := pluginsdk.CheckSkillName(name); err != nil {
		return Skill{}, fmt.Errorf("its name would be %w", err)
	}
	if err := checkTree(fsys, at); err != nil {
		return Skill{}, err
	}
	b, err := fs.ReadFile(fsys, path.Join(at, SkillFile))
	if errors.Is(err, fs.ErrNotExist) {
		return Skill{}, fmt.Errorf("no %s", SkillFile)
	} else if err != nil {
		return Skill{}, cleanErr(err)
	}
	front, _, ok := frontmatter(b)
	if !ok {
		return Skill{}, fmt.Errorf("%s has no frontmatter (--- then description: … then ---)", SkillFile)
	}
	desc, ok := description(front)
	switch n := utf8.RuneCountInString(desc); {
	case !ok || desc == "":
		return Skill{}, fmt.Errorf("%s has no description: Claude decides when to use a skill by it", SkillFile)
	case n > pluginsdk.MaxSkillDescription:
		return Skill{}, fmt.Errorf("%s: its description is longer than %d characters", SkillFile, pluginsdk.MaxSkillDescription)
	}
	return Skill{Folder: folder, Name: name, Description: desc}, nil
}

// checkTree refuses a skill folder with links, too many or too big files, or folders too deep.
func checkTree(fsys fs.FS, at string) error {
	files, size := 0, int64(0)
	return fs.WalkDir(fsys, at, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return cleanErr(err)
		}
		rel := strings.TrimPrefix(strings.TrimPrefix(p, at), "/")
		switch {
		case d.Type()&fs.ModeSymlink != 0:
			return fmt.Errorf("%s is a link: a skill's files are copied, links are not", rel)
		case d.IsDir():
			if strings.Count(rel, "/") >= maxDepth {
				return fmt.Errorf("%s is more than %d folders deep", rel, maxDepth)
			}
			return nil
		case !d.Type().IsRegular():
			return fmt.Errorf("%s is not a regular file", rel)
		}
		fi, err := d.Info()
		if err != nil {
			return cleanErr(err)
		}
		files++
		size += fi.Size()
		switch {
		case files > maxFiles:
			return fmt.Errorf("more than %d files", maxFiles)
		case size > maxBytes:
			return fmt.Errorf("more than %d KiB", maxBytes>>10)
		}
		return nil
	})
}

// Files reads the files of skill s of the package fsys, whose skills folder is dir, by their
// slash path in the skill's folder, its SKILL.md named s.Name.
func Files(fsys fs.FS, dir string, s Skill) (map[string][]byte, error) {
	at := path.Join(path.Clean(dir), s.Folder)
	if err := checkTree(fsys, at); err != nil {
		return nil, err
	}
	out := map[string][]byte{}
	err := fs.WalkDir(fsys, at, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := fs.ReadFile(fsys, p)
		if err != nil {
			return err
		}
		out[strings.TrimPrefix(p, at+"/")] = b
		return nil
	})
	if err != nil {
		return nil, cleanErr(err)
	}
	b, ok := out[SkillFile]
	if !ok {
		return nil, fmt.Errorf("no %s", SkillFile)
	}
	if out[SkillFile], err = Rename(b, s.Name); err != nil {
		return nil, err
	}
	return out, nil
}

// Rename sets the name in a SKILL.md's frontmatter to name, adding it when there is none.
func Rename(skill []byte, name string) ([]byte, error) {
	front, body, ok := frontmatter(skill)
	if !ok {
		return nil, fmt.Errorf("%s has no frontmatter", SkillFile)
	}
	line := "name: " + name
	lines := slices.Clone(front)
	if i := slices.IndexFunc(lines, func(l string) bool { return strings.HasPrefix(l, "name:") }); i >= 0 {
		// A block scalar's lines go with it.
		end := i + 1
		for end < len(lines) && lines[end] != "" && (lines[end][0] == ' ' || lines[end][0] == '\t') {
			end++
		}
		lines = slices.Replace(lines, i, end, line)
	} else {
		lines = slices.Insert(lines, 0, line)
	}
	var b bytes.Buffer
	b.WriteString("---\n")
	for _, l := range lines {
		b.WriteString(l)
		b.WriteByte('\n')
	}
	b.WriteString("---\n")
	b.WriteString(body)
	return b.Bytes(), nil
}

// frontmatter splits a SKILL.md into its YAML frontmatter's lines and the text after it.
func frontmatter(b []byte) (front []string, body string, ok bool) {
	text := strings.ReplaceAll(strings.TrimPrefix(string(b), "\xef\xbb\xbf"), "\r\n", "\n")
	rest, ok := strings.CutPrefix(text, "---\n")
	if !ok {
		return nil, "", false
	}
	lines := strings.Split(rest, "\n")
	end := slices.IndexFunc(lines, func(l string) bool { return strings.TrimRight(l, " \t") == "---" })
	if end < 0 {
		return nil, "", false
	}
	return lines[:end], strings.Join(lines[end+1:], "\n"), true
}

// description is the frontmatter's description on one line.
func description(front []string) (string, bool) {
	if !slices.ContainsFunc(front, func(l string) bool { return strings.HasPrefix(l, "description:") }) {
		return "", false
	}
	text := "---\n" + strings.Join(front, "\n") + "\n---\n"
	d := fsx.FrontmatterDescription(text)
	return d, true
}

// cleanErr drops the path an fs error repeats: the caller names it.
func cleanErr(err error) error {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		return pe.Err
	}
	return err
}
