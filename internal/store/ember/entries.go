package ember

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// MemoryEntry is one private fact. The date and source survive edits unless
// the supplied attribution itself repeats the replaced fact.
type MemoryEntry struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Text    string `json:"text,omitempty"`
	Project string `json:"project,omitempty"`
	Source  string `json:"source,omitempty"`
	Date    string `json:"date,omitempty"`
}

// MemoryKinds are the categories exposed by the registry.
var MemoryKinds = []string{"personal", "project", "working", "historical"}

// An explicit entry is a regular Markdown bullet with its metadata in a comment.
// Keeping both in MEMORY.md lets an edit of an old note commit in one rename. The
// consolidator sees only the ordinary Markdown and cannot rewrite explicit entries.
const (
	entryMarker = "- <!-- ember-memory "
	maxSaved    = 32 << 10 // separate from the consolidator's maxMemory
)

func (e MemoryEntry) line() string {
	text := e.Text
	e.Text = ""
	meta, _ := json.Marshal(e) // strings only
	return entryMarker + string(meta) + " --> " + text
}

func cleanEntry(e MemoryEntry) (MemoryEntry, error) {
	if !slices.Contains(MemoryKinds, e.Kind) {
		return MemoryEntry{}, fmt.Errorf("%w: unknown memory kind %q", ErrInvalidArgument, e.Kind)
	}
	for _, v := range []struct {
		name string
		s    *string
		max  int
	}{{"text", &e.Text, 4000}, {"project", &e.Project, 250}, {"source", &e.Source, 1000}} {
		s, err := cleanText(v.name, *v.s, v.max)
		if err != nil {
			return MemoryEntry{}, err
		}
		*v.s = strings.Join(strings.Fields(s), " ")
	}
	if e.Text == "" {
		return MemoryEntry{}, fmt.Errorf("%w: a memory needs text", ErrInvalidArgument)
	}
	return e, nil
}

// A row spans whole lines of the original file. Never rewrite unrelated Markdown.
type memoryRow struct {
	MemoryEntry
	start, end int
	saved      bool
}

type memoryDoc struct {
	raw         string
	rows        []memoryRow
	corrections corrections
}

// parseMemory indexes the short bullets consolidation produces, including dated
// 'ember remember' lines. Prose (including the stock introduction) stays verbatim.
// Untagged bullets get a content id so a stale edit cannot hit a new line at that
// position after consolidation. Duplicate bullets are separately addressable.
func parseMemory(raw string) (memoryDoc, error) {
	var doc memoryDoc
	raw, err := doc.corrections.decode(raw)
	if err != nil {
		return memoryDoc{}, err
	}
	doc.raw = raw
	seen := make(map[string]int)
	section := ""
	at := 0
	for line := range strings.SplitAfterSeq(raw, "\n") {
		start := at
		at += len(line)
		body := strings.TrimSpace(line)
		switch {
		case strings.HasPrefix(body, "#"):
			section = strings.TrimSpace(strings.TrimLeft(body, "#"))
			continue
		case strings.HasPrefix(body, entryMarker):
			meta, text, ok := strings.Cut(strings.TrimPrefix(body, entryMarker), " --> ")
			var e MemoryEntry
			if !ok || json.Unmarshal([]byte(meta), &e) != nil || !strings.HasPrefix(e.ID, "m-") || !slices.Contains(MemoryKinds, e.Kind) || text == "" || seen[e.ID] != 0 {
				return memoryDoc{}, fmt.Errorf("%w: invalid saved entry in MEMORY.md", ErrFailedPrecondition)
			}
			seen[e.ID]++
			e.Text = text
			doc.rows = append(doc.rows, memoryRow{e, start, at, true})
		case strings.HasPrefix(body, "- "), strings.HasPrefix(body, "* "), strings.HasPrefix(body, "+ "):
			e := MemoryEntry{Kind: "historical", Source: memoryFile, Text: strings.TrimSpace(body[2:])}
			if section != "" && section != "Memory" {
				e.Source += " · " + section
			}
			switch strings.ToLower(section) {
			case "personal", "preferences", "people":
				e.Kind = "personal"
			case "project", "projects", "project conventions":
				e.Kind = "project"
			case "working", "open follow-ups", "follow-ups":
				e.Kind = "working"
			}
			if date := datedFact.FindString(e.Text); date != "" && len(e.Text) > len(date) {
				e.Date = strings.TrimPrefix(date, "- ")[:len(time.DateOnly)]
				e.Text = strings.TrimPrefix(e.Text, date)
			}
			doc.rows = append(doc.rows, memoryRow{e, start, at, false})
		case body != "" && (line[0] == ' ' || line[0] == '\t') && len(doc.rows) > 0:
			last := &doc.rows[len(doc.rows)-1]
			if !last.saved && last.end == start {
				last.Text += " " + body
				last.end = at
			}
		}
	}
	// Include continuation lines. When a duplicate goes away, invalidate the
	// group's old ids instead of letting the next copy inherit the deleted id.
	for i := range doc.rows {
		row := &doc.rows[i]
		if !row.saved {
			sum := sha256.Sum256([]byte(row.Source + "\n" + strings.TrimSpace(raw[row.start:row.end])))
			row.ID = fmt.Sprintf("md-%x", sum[:10])
			seen[row.ID]++
		}
	}
	ordinal := make(map[string]int)
	for i := range doc.rows {
		row := &doc.rows[i]
		if n := seen[row.ID]; n > 1 {
			ordinal[row.ID]++
			row.ID += fmt.Sprintf("-%d-of-%d", ordinal[row.ID], n)
		}
	}
	return doc, nil
}

// split returns the ordinary Markdown, the saved lines to put back verbatim after
// consolidation and their rendering for Ember. Source quotes stay out of its seed.
func (doc memoryDoc) split() (plain string, saved []string, prompt string) {
	var md, facts strings.Builder
	at := 0
	for _, row := range doc.rows {
		if !row.saved {
			continue
		}
		md.WriteString(doc.raw[at:row.start])
		saved = append(saved, strings.TrimRight(doc.raw[row.start:row.end], "\r\n"))
		at = row.end
		label := row.Kind
		if row.Project != "" {
			label += " · " + row.Project
		}
		if row.Date != "" {
			label += " · " + row.Date
		}
		fmt.Fprintf(&facts, "- [%s] %s\n", label, row.Text)
	}
	md.WriteString(doc.raw[at:])
	return md.String(), saved, facts.String()
}

// readMemoryLocked never treats a failed read as an empty file on a write path.
func (s *Store) readMemoryLocked() (memoryDoc, error) {
	b, err := os.ReadFile(filepath.Join(s.opts.Dir, memoryFile))
	if errors.Is(err, os.ErrNotExist) {
		return memoryDoc{}, nil
	}
	if err != nil {
		return memoryDoc{}, fmt.Errorf("ember: read MEMORY.md: %w", err)
	}
	return parseMemory(string(b))
}

// MemoryEntries reads both kinds of bullet without creating a home or migrating it.
func (s *Store) MemoryEntries() ([]MemoryEntry, error) {
	s.memMu.Lock()
	defer s.memMu.Unlock()
	doc, err := s.readMemoryLocked()
	if err != nil {
		return nil, err
	}
	entries := make([]MemoryEntry, len(doc.rows))
	for i, row := range doc.rows {
		entries[i] = row.MemoryEntry
	}
	return entries, nil
}

// AddMemory saves a fact at once, even before the resident is enabled.
func (s *Store) AddMemory(e MemoryEntry) (MemoryEntry, error) {
	e.ID = "m-" + rand.Text()
	e.Date = s.opts.Now().In(s.opts.Location).Format(time.DateOnly)
	return s.changeMemory("", &e)
}

// EditMemory replaces just this entry's kind, text and optional project.
func (s *Store) EditMemory(e MemoryEntry) (MemoryEntry, error) {
	if e.ID == "" {
		return MemoryEntry{}, fmt.Errorf("%w: missing memory id", ErrInvalidArgument)
	}
	return s.changeMemory(e.ID, &e)
}

// ForgetMemory removes one entry and returns it.
func (s *Store) ForgetMemory(id string) (MemoryEntry, error) {
	if id == "" {
		return MemoryEntry{}, fmt.Errorf("%w: missing memory id", ErrInvalidArgument)
	}
	return s.changeMemory(id, nil)
}

func (s *Store) changeMemory(id string, next *MemoryEntry) (MemoryEntry, error) {
	s.memMu.Lock()
	defer s.memMu.Unlock()
	doc, err := s.readMemoryLocked()
	if err != nil {
		return MemoryEntry{}, err
	}
	return s.changeMemoryLocked(doc, id, next)
}

func (s *Store) changeMemoryLocked(doc memoryDoc, id string, next *MemoryEntry) (MemoryEntry, error) {
	var err error
	var row memoryRow
	if id != "" {
		i := slices.IndexFunc(doc.rows, func(r memoryRow) bool { return r.ID == id })
		if i < 0 {
			return MemoryEntry{}, fmt.Errorf("%w: no Ember memory %s", ErrNotFound, id)
		}
		row = doc.rows[i]
	}
	out, replacement := row.MemoryEntry, ""
	if next != nil {
		if id != "" {
			next.Source, next.Date = row.Source, row.Date
			if !row.saved {
				next.ID = "m-" + rand.Text()
			}
		}
		out, err = cleanEntry(*next)
		if err != nil {
			return MemoryEntry{}, err
		}
	}
	changed := id != "" && (next == nil || row.Text != out.Text)
	var removed corrections
	if changed {
		removed.exclude(row.MemoryEntry)
		if next != nil && !strings.HasPrefix(row.Source, "Ember chat · ") && removed.matches(row.Source) {
			out.Source = "Edited in Ember"
		}
	}
	if next != nil {
		replacement = out.line()
	}
	body := doc.raw
	if id == "" {
		if body == "" {
			body = defaultMemory
		}
		body = AddNote(body, replacement)
	} else {
		if next != nil {
			// Retain the old line ending (including no final newline).
			old := body[row.start:row.end]
			replacement += old[len(strings.TrimRight(old, "\r\n")):]
		}
		body = body[:row.start] + replacement + body[row.end:]
	}
	if next != nil {
		updated, err := parseMemory(body)
		if err != nil {
			return MemoryEntry{}, err
		}
		if _, _, prompt := updated.split(); len(prompt) > maxSaved {
			return MemoryEntry{}, fmt.Errorf("%w: saved Ember memory is full (32 KiB)", ErrFailedPrecondition)
		}
	}
	if err := os.MkdirAll(s.opts.Dir, 0o700); err != nil {
		return MemoryEntry{}, fmt.Errorf("ember: make its home: %w", err)
	}
	if changed {
		doc.corrections.exclude(row.MemoryEntry)
		if err := s.invalidateMemoryCaches(row.MemoryEntry, removed); err != nil {
			return MemoryEntry{}, err
		}
	}
	if err := writeAtomic(filepath.Join(s.opts.Dir, memoryFile), []byte(doc.corrections.encode(body))); err != nil {
		return MemoryEntry{}, err
	}
	if id != "" {
		s.memoryCorrections++
	}
	return out, nil
}

// RefreshSeed takes current memory when a prepared Ember epoch actually starts.
// Reuse that epoch's other files: reading the conversation again would include the
// first message itself. Leave custom thread.reseed prefixes alone.
func (s *Store) RefreshSeed(prefix string) string {
	if !strings.HasPrefix(prefix, SeedHeader+"\n") {
		return prefix
	}
	s.memMu.Lock()
	defer s.memMu.Unlock()
	memory := s.readFile(memoryFile)
	board := s.readFile(filepath.Join(seedDir, boardFile))
	projects := s.readFile(filepath.Join(seedDir, projectFile))
	recent := s.readFile(filepath.Join(seedDir, recentFile))
	return Prefix(memory, board, projects, truncate(recent, RecentBudget(memory, board, projects), "\n[RECENT.md cut here]"))
}
