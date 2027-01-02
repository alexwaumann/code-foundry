package ember

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"
)

// Commit the exclusions with the edit in MEMORY.md. Never put deleted text,
// provenance, or a second transcript in a suppression file. The salt is local,
// not a secret: someone with file access can still test guesses.
const correctionMarker = "<!-- ember-corrections "

type corrections struct {
	Salt string `json:"salt"`
	// Digests grouped by phrase length. Zero is reserved for source item ids.
	Hashes map[int]map[string]bool `json:"hashes"`
}

func (c *corrections) decode(raw string) (string, error) {
	// A file containing only the comment may have been whitespace-trimmed
	// by the seed reader. Include a virtual first newline for that case.
	before, rest, ok := strings.Cut("\n"+raw, "\n"+correctionMarker)
	if !ok {
		return raw, nil
	}
	line, after, _ := strings.Cut(rest, "\n")
	data, ok := strings.CutSuffix(strings.TrimSuffix(line, "\r"), " -->")
	invalid := fmt.Errorf("%w: invalid corrections in MEMORY.md", ErrFailedPrecondition)
	if !ok || strings.Contains(after, correctionMarker) || json.Unmarshal([]byte(data), c) != nil || c.Salt == "" || len(c.Hashes) == 0 {
		return "", invalid
	}
	for n, hashes := range c.Hashes {
		if n < 0 || len(hashes) == 0 {
			return "", invalid
		}
		for hash, enabled := range hashes {
			if b, err := hex.DecodeString(hash); err != nil || len(b) != sha256.Size || !enabled {
				return "", invalid
			}
		}
	}
	return strings.TrimPrefix(before, "\n") + after, nil
}

func (c corrections) encode(body string) string {
	if c.Salt == "" {
		return body
	}
	data, _ := json.Marshal(c)
	return body + "\n" + correctionMarker + string(data) + " -->\n"
}

func (c corrections) digest(text string) string {
	hash := sha256.Sum256([]byte(c.Salt + "\n" + text))
	return hex.EncodeToString(hash[:])
}

// Match whole consecutive words, ignoring case, spacing, Markdown emphasis,
// and punctuation. This cannot reliably recognize paraphrases.
func factWords(text string) []string {
	words := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsPunct(r) || r == '`' || r == '~'
	})
	if len(words) == 0 && strings.TrimSpace(text) != "" {
		return strings.Fields(text)
	}
	return words
}

func (c *corrections) exclude(e MemoryEntry) {
	if c.Salt == "" {
		c.Salt, c.Hashes = rand.Text(), make(map[int]map[string]bool)
	}
	add := func(n int, text string) {
		if c.Hashes[n] == nil {
			c.Hashes[n] = make(map[string]bool)
		}
		c.Hashes[n][c.digest(text)] = true
	}
	words := factWords(e.Text)
	add(len(words), strings.Join(words, " "))
	// The drawer and the resident both use this source convention. A
	// bookmark may summarize the message in completely different words.
	if id, ok := strings.CutPrefix(e.Source, "Ember chat · "); ok && id != "" {
		add(0, id)
	}
}

func (c corrections) matches(text string) bool {
	if c.Salt == "" {
		return false
	}
	words := factWords(text)
	for n, hashes := range c.Hashes {
		if n == 0 || n > len(words) {
			continue
		}
		for i := 0; i <= len(words)-n; i++ {
			if hashes[c.digest(strings.Join(words[i:i+n], " "))] {
				return true
			}
		}
	}
	return false
}

func (c corrections) omitMessage(m Message) bool {
	if sources := c.Hashes[0]; sources != nil {
		for _, id := range []string{m.ItemID, m.replyTo} {
			if id != "" && sources[c.digest(id)] {
				return true
			}
		}
	}
	return c.matches(m.Text)
}

// A returned bullet can put the old words inside a longer sentence or move
// them to a different section. Keep independent bullets. If we cannot isolate
// the match safely (e.g. free prose), refuse the rewrite.
func (c corrections) filterSummary(body string) (string, error) {
	if c.Salt == "" {
		return body, nil
	}
	doc, err := parseMemory(body)
	if err != nil {
		return "", err
	}
	var kept strings.Builder
	at := 0
	for _, r := range doc.rows {
		if c.matches(r.Text) {
			kept.WriteString(body[at:r.start])
			at = r.end
		}
	}
	kept.WriteString(body[at:])
	if c.matches(kept.String()) {
		return "", errors.New("consolidation repeated corrected memory outside a bullet")
	}
	return kept.String(), nil
}

var consolidationLog = regexp.MustCompile(`^[0-9]{8}T[0-9]{6}Z-(input|output)\.md$`)

// Old debug prompts have no source ids. Drop these generated copies
// before committing a correction. Keep an unrelated pending RECENT intact.
func (s *Store) invalidateMemoryCaches(old MemoryEntry, changed corrections) error {
	_, err := s.clearMemoryCaches(old, changed, "")
	return err
}

// clearMemoryCaches is invalidateMemoryCaches, which moves the consolidation files into hold
// rather than delete them, when hold is not "" (a forget's undo holds them): moved names them.
// RECENT.md is made again from the conversation, and goes.
func (s *Store) clearMemoryCaches(old MemoryEntry, changed corrections, hold string) (moved []string, err error) {
	dir := filepath.Join(s.opts.Dir, consolDir)
	files, err := os.ReadDir(dir)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("ember: list consolidation logs: %w", err)
	}
	recent := filepath.Join(s.opts.Dir, seedDir, recentFile)
	b, err := os.ReadFile(recent)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("ember: read recent cache: %w", err)
	}
	id, linked := strings.CutPrefix(old.Source, "Ember chat · ")
	if changed.matches(string(b)) || linked && strings.Contains(string(b), " · item "+id+"\n") {
		if err := os.Remove(recent); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("ember: clear generated memory cache: %w", err)
		}
	}
	if hold != "" {
		if err := os.MkdirAll(hold, 0o700); err != nil {
			return nil, fmt.Errorf("ember: hold generated memory cache: %w", err)
		}
	}
	for _, file := range files {
		if file.IsDir() || !consolidationLog.MatchString(file.Name()) {
			continue
		}
		p := filepath.Join(dir, file.Name())
		if hold == "" {
			err = os.Remove(p)
		} else if err = os.Rename(p, filepath.Join(hold, file.Name())); err == nil {
			moved = append(moved, file.Name())
		}
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return moved, fmt.Errorf("ember: clear generated memory cache: %w", err)
		}
	}
	return moved, nil
}

// Explicitly saved facts, including re-taught ones, always travel separately.
// Exclude their echoes too, or a duplicate summary can survive a later forget.
func (doc memoryDoc) automaticExclusions() corrections {
	c := doc.corrections
	// This document belongs only to this consolidation. Clone the maps so
	// temporary exclusions never become part of its persistent corrections.
	c.Hashes = make(map[int]map[string]bool)
	for n, hashes := range doc.corrections.Hashes {
		c.Hashes[n] = maps.Clone(hashes)
	}
	for _, r := range doc.rows {
		if r.saved {
			c.exclude(r.MemoryEntry)
		}
	}
	return c
}
