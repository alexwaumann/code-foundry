package thread

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/alexwaumann/code-foundry/internal/store/artifact"
)

// An artifact tagged in the composer reaches Claude with its title, file, version and the other
// threads that link it, and links the thread as the user's. The same line typed, or from the CLI,
// is completed and links nothing; an unknown id says so.
func TestArtifactTagsCompleteAndLink(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	maker := e.connected(CreateOptions{Name: "Maker"})
	page := e.file("usage.html", "")
	a := e.attach(maker.ID, AttachOptions{Attachment: artifact.Attachment{Files: []string{page}, Title: "Usage"}}).Artifact
	done := `[Artifact "Usage" (id ` + a.ID + `); file: ` + page + `; no versions yet; also linked by thread "Maker" (` + maker.ID + `)]`
	fixture := `[Artifact "x" (id a-00000000000f)]`
	linked := func(id string) artifact.Source {
		for _, l := range e.artifacts.Snapshot().Get(a.ID).Threads() {
			if l.ThreadID == id {
				return l.Source
			}
		}
		return ""
	}

	target := e.connected(CreateOptions{Name: "target"})
	msg := Message{
		Text:         `see [Artifact "old title" (id ` + a.ID + `)] and [Artifact "Gone" (id a-000000000000)] ` + fixture,
		ComposerText: `see [old title](cf-artifact://` + a.ID + `) and [Gone](cf-artifact://a-000000000000) ` + fixture,
	}
	if _, err := e.m.Send(e.ctx(), target.ID, msg); err != nil {
		t.Fatal(err)
	}
	want := `see ` + done + ` and [Artifact "Gone" (id a-000000000000); not found] ` + fixture
	if got := e.waitSent("the message", func(m map[string]any) bool { return strings.HasPrefix(userTextOf(m), "see") }); userTextOf(got) != want {
		t.Errorf("claude got\n%q\nwant\n%q", userTextOf(got), want)
	}
	if got := linked(target.ID); got != artifact.ByUser {
		t.Errorf("the tagged thread links it as %q, want the user's", got)
	}

	typed := e.connected(CreateOptions{Name: "typed"})
	if _, err := e.m.Send(e.ctx(), typed.ID, Message{Text: `typed [Artifact "Usage" (id ` + a.ID + `)]`}); err != nil {
		t.Fatal(err)
	}
	others := `also linked by threads "Maker" (` + maker.ID + `), "target" (` + target.ID + `)]`
	if got := userTextOf(e.waitSent("the typed message", func(m map[string]any) bool { return strings.HasPrefix(userTextOf(m), "typed") })); !strings.HasSuffix(got, others) {
		t.Errorf("claude got %q, want it to end in %q", got, others)
	}
	if got := linked(typed.ID); got != "" {
		t.Errorf("a typed line linked it (%q)", got)
	}
}

// An artifact that only Ember's thread links is Ember's: a tag of it in another thread is not
// completed and links nothing, until another thread links it. Ember is never named among those
// that link it.
func TestEmbersArtifactsStayEmbers(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	ember, _, err := e.m.EnsureResident(e.ctx(), "ember", ResidentOptions{Cwd: filepath.Join(e.home, "residents", "ember"), DisplayName: "Ember"})
	if err != nil {
		t.Fatal(err)
	}
	a := e.attach(ember.ID, AttachOptions{Attachment: artifact.Attachment{Files: []string{e.file("notes.md", "# Notes\n")}}}).Artifact
	other := e.connected(CreateOptions{Name: "other"})
	send := func(prefix string) string {
		t.Helper()
		if _, err := e.m.Send(e.ctx(), other.ID, Message{
			Text: prefix + ` [Artifact "Notes" (id ` + a.ID + `)]`, ComposerText: prefix + ` [Notes](cf-artifact://` + a.ID + `)`,
		}); err != nil {
			t.Fatal(err)
		}
		return userTextOf(e.waitSent(prefix, func(m map[string]any) bool { return strings.HasPrefix(userTextOf(m), prefix) }))
	}
	if got := send("first"); got != `first [Artifact "Notes" (id `+a.ID+`); not found]` {
		t.Errorf("claude got %q", got)
	}
	if e.artifacts.Snapshot().Get(a.ID).LinkedBy(other.ID) {
		t.Error("Ember's artifact was linked to another thread")
	}
	worker := e.create(CreateOptions{Name: "worker"})
	if _, _, err := e.artifacts.Link(e.ctx(), a.ID, worker.ID, artifact.Manual, true); err != nil {
		t.Fatal(err)
	}
	if got := send("linked"); !strings.HasSuffix(got, `; also linked by thread "worker" (`+worker.ID+`)]`) || !e.artifacts.Snapshot().Get(a.ID).LinkedBy(other.ID) {
		t.Errorf("one that another thread links: claude got %q, linked %v", got, e.artifacts.Snapshot().Get(a.ID).LinkedBy(other.ID))
	}
}

// Prompt history reads an artifact tag as its label, and a typed one as its title.
func TestPromptTextOfArtifactTags(t *testing.T) {
	t.Parallel()
	none := func(string) (string, bool) { return "", false }
	display, restore := promptText("x", `see [Usage](cf-artifact://a-0123456789ab) now`, none)
	if display != "see Usage now" || restore != `see [Usage](cf-artifact://a-0123456789ab) now` {
		t.Errorf("composer: %q, %q", display, restore)
	}
	if display, _ := promptText(`see [Artifact "Usage" (id a-0123456789ab)] now`, "", none); display != "see Usage now" {
		t.Errorf("typed: %q", display)
	}
}
