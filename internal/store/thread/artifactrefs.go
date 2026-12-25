package thread

import (
	"context"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/alexwaumann/code-foundry/internal/store/artifact"
)

func init() {
	registerRefs((*Manager).rewriteArtifactRefs)
	// In prompt history a tag reads as its label, the title when it was inserted, and a
	// projection as its title.
	registerPromptTag(promptTag{
		token: composerArtifactTag, tokenText: func(sub []string) string { return labelOr(sub[1], sub[2]) },
		typed: artifactRefPattern, typedText: func(sub []string) string { return labelOr(sub[1], sub[2]) },
	})
}

// labelOr is label trimmed, or id when it is blank.
func labelOr(label, id string) string {
	if l := strings.TrimSpace(label); l != "" {
		return l
	}
	return id
}

// Artifact references in a message (refs.go).
//
// The GUI composer's artifact tag, "[label](cf-artifact://<id>)" in its text (gui
// lib/artifactTag.ts), reaches the daemon as one bracketed line naming the artifact by its id:
//
//	[Artifact "Usage" (id a-0123456789ab)]
//
// rewriteArtifactRefs completes each line with what the thread needs to work on it: its current
// title, its file (or files, for images), its current version, and the other threads that link it:
//
//	[Artifact "Usage" (id a-0123456789ab); file: /Users/me/.code-foundry/artifacts/s-…/usage.html;
//	version 3; also linked by thread "Fix resize race" (s-0123456789ab)]
//
// A tag in the composer also links the artifact to the thread, as the user's (artifact.ByUser).
// The same line typed as text, or sent by the CLI or by another thread, is completed and links
// nothing. An id the daemon does not know, or one of Ember's artifacts that the thread may not
// know of (artifact.KeptFrom), keeps the title as written and says "; not found". As with thread
// references, a message from the composer has only the lines of its own tags completed.

// composerArtifactTag matches an artifact tag in the GUI composer's text; 1 the label, 2 the id.
var composerArtifactTag = regexp.MustCompile(`\[([^\[\]\n]*)\]\(cf-artifact://([A-Za-z0-9_-]{1,64})\)`)

// artifactRefPattern matches the GUI's projection of an artifact tag: a title without quotes,
// brackets or line breaks, and an artifact id.
var artifactRefPattern = regexp.MustCompile(`\[Artifact "([^"\[\]\r\n]*)" \(id ([A-Za-z0-9_-]{1,64})\)\]`)

// artifactRefOthers is how many other threads a reference names; the rest are counted.
const artifactRefOthers = 5

// rewriteArtifactRefs completes the artifact references in prompt, a message to thread id, and links
// those that the composer tags to the thread.
func (m *Manager) rewriteArtifactRefs(id, prompt, composer string) string {
	store := m.artifactStore()
	if store == nil || !strings.Contains(prompt, `[Artifact "`) {
		return prompt
	}
	var tagged map[string]bool
	if strings.TrimSpace(composer) != "" {
		tagged = map[string]bool{}
		for _, sub := range composerArtifactTag.FindAllStringSubmatch(composer, -1) {
			tagged[sub[2]] = true
		}
	}
	var unknown []string
	linked := map[string]bool{}
	out := artifactRefPattern.ReplaceAllStringFunc(prompt, func(line string) string {
		sub := artifactRefPattern.FindStringSubmatch(line)
		title, ref := sub[1], sub[2]
		if tagged != nil && !tagged[ref] {
			return line
		}
		who := artifact.Who{Thread: id}
		a, err := store.Get(ref)
		if err != nil || store.KeptFrom(a, who) {
			unknown = append(unknown, ref)
			return `[Artifact "` + title + `" (id ` + ref + `); not found]`
		}
		if tagged != nil && !linked[ref] {
			linked[ref] = true
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			if _, _, err := store.Link(ctx, a.ID, id, artifact.ByUser, true); err != nil {
				m.log.Warn("could not link a tagged artifact", "thread", id, "artifact", a.ID, "err", err)
			}
			cancel()
		}
		return m.artifactRefLine(store.Shown(a, who), id, title)
	})
	if len(unknown) > 0 {
		m.log.Warn("artifact references to unknown artifacts", "thread", id, "ids", unknown)
	}
	return out
}

// artifactRefLine is a's completed reference for thread id; title is the one written, kept when a
// has none.
func (m *Manager) artifactRefLine(a *artifact.Artifact, id, title string) string {
	if t := cleanRefName(a.Title()); t != "" {
		title = t
	}
	var b strings.Builder
	fmt.Fprintf(&b, `[Artifact "%s" (id %s); `, title, a.ID)
	if len(a.Files) == 1 {
		b.WriteString("file: " + a.Files[0])
	} else {
		b.WriteString("files: " + strings.Join(a.Files, ", "))
	}
	if a.Current > 0 {
		b.WriteString("; version " + strconv.Itoa(a.Current))
	} else {
		b.WriteString("; no versions yet")
	}
	snap := m.Snapshot()
	var others []string
	n := 0
	for _, l := range a.Threads() {
		s, ok := snap.Thread(l.ThreadID)
		if !ok || l.ThreadID == id {
			continue
		}
		if n++; n <= artifactRefOthers {
			others = append(others, fmt.Sprintf(`"%s" (%s)`, cleanRefName(s.Name), l.ThreadID))
		}
	}
	if n > artifactRefOthers {
		others = append(others, fmt.Sprintf("%d more", n-artifactRefOthers))
	}
	switch len(others) {
	case 0:
		b.WriteString("; no other thread links it")
	case 1:
		b.WriteString("; also linked by thread " + others[0])
	default:
		b.WriteString("; also linked by threads " + strings.Join(others, ", "))
	}
	b.WriteString("]")
	return b.String()
}
