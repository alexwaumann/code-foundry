package pageop

import (
	"encoding/json"
	"slices"

	"github.com/alexwaumann/code-foundry/internal/command"
	"github.com/alexwaumann/code-foundry/internal/store/ember"
	"github.com/alexwaumann/code-foundry/internal/store/plugin"
	"github.com/alexwaumann/code-foundry/internal/store/thread"
	"github.com/alexwaumann/code-foundry/pluginsdk/pageapi"
)

// Ember's chat is what the user and Ember say to each other, as its memory and requests are
// (emberPrivate): for Ember, the window and the user's own terminal. Another thread, a page or
// a plugin does not read it in thread.transcript or thread.item, and does not find it with
// thread.search or thread.prompts (plugin.CallerGuard). What Ember sends a worker is in the
// worker's own conversation, which this leaves alone.

var (
	_ plugin.CallerGuard[pageapi.TranscriptArgs, json.RawMessage]              = threadTranscript{}
	_ plugin.CallerGuard[pageapi.ThreadItemArgs, pageapi.TranscriptItem]       = threadItem{}
	_ plugin.CallerGuard[pageapi.ThreadSearchArgs, pageapi.ThreadSearchResult] = threadSearch{}
	_ plugin.CallerGuard[pageapi.ThreadPromptsArgs, pageapi.PromptList]        = threadPrompts{}
)

func (p threadTranscript) Keep(by command.Asker, a pageapi.TranscriptArgs) (func(json.RawMessage) json.RawMessage, error) {
	return nil, p.keepChat(by, a.ID)
}

func (p threadItem) Keep(by command.Asker, a pageapi.ThreadItemArgs) (func(pageapi.TranscriptItem) pageapi.TranscriptItem, error) {
	return nil, p.keepChat(by, a.ID)
}

func (p threadPrompts) Keep(by command.Asker, a pageapi.ThreadPromptsArgs) (func(pageapi.PromptList) pageapi.PromptList, error) {
	if err := p.keepChat(by, a.ID); err != nil || !p.keptFromChat(by) {
		return nil, err
	}
	return func(l pageapi.PromptList) pageapi.PromptList {
		chat := p.emberThread()
		l.Items = slices.DeleteFunc(slices.Clone(l.Items), func(s pageapi.SentPrompt) bool { return s.ThreadID == chat })
		return l
	}, nil
}

func (p threadSearch) Keep(by command.Asker, _ pageapi.ThreadSearchArgs) (func(pageapi.ThreadSearchResult) pageapi.ThreadSearchResult, error) {
	if !p.keptFromChat(by) {
		return nil, nil
	}
	return func(r pageapi.ThreadSearchResult) pageapi.ThreadSearchResult {
		chat := p.emberThread()
		if chat == "" {
			return r
		}
		names := slices.Clone(r.Threads.Items)
		r.Threads.Items = slices.DeleteFunc(names, func(m pageapi.ThreadNameMatch) bool { return m.ThreadID == chat })
		r.Threads.Total -= int32(len(names) - len(r.Threads.Items))
		groups := r.Groups.Items
		r.Groups.Items = make([]pageapi.ThreadHits, 0, len(groups))
		for _, g := range groups {
			if g.ThreadID == chat {
				r.Groups.Total--
				r.Groups.HitCount -= g.Total
				continue
			}
			r.Groups.Items = append(r.Groups.Items, g)
		}
		return r
	}, nil
}

// keepChat refuses by the conversation of thread id if it is Ember's and by may not have it.
func (d Deps) keepChat(by command.Asker, id string) error {
	if id == "" || id != d.emberThread() || !d.keptFromChat(by) {
		return nil
	}
	return pageapi.Errorf(pageapi.Invalid, "thread %s is Ember's chat, which is for the user and Ember alone: send Ember a message instead", id)
}

// keptFromChat: by is neither the user nor Ember. A page and a plugin are Outside.
func (d Deps) keptFromChat(by command.Asker) bool {
	switch {
	case !by.Agent && !by.Outside:
		return false
	case by.Agent && by.Thread != "" && by.Thread == d.emberThread():
		return false
	}
	return true
}

// emberThread is Ember's resident thread, "" while there is none. It is the one thread of its
// name, also while Ember is off.
func (d Deps) emberThread() string {
	if d.Threads == nil {
		return ""
	}
	for _, t := range d.Threads.Snapshot().Threads {
		if t.Kind == thread.KindResident && t.ResidentName == ember.Name {
			return t.ID
		}
	}
	return ""
}
