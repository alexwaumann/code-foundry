package api

import (
	"context"
	"errors"
	"slices"

	"connectrpc.com/connect"

	v1 "github.com/alexwaumann/code-foundry/gen/go/codefoundry/v1"
	"github.com/alexwaumann/code-foundry/internal/bus"
	"github.com/alexwaumann/code-foundry/internal/capability"
	"github.com/alexwaumann/code-foundry/internal/dictate"
	"github.com/alexwaumann/code-foundry/internal/store/dictation"
)

// DictationVocabulary is the word list of the dictation store. Only DictationService returns it
// (docs/notes/dictation-vocabulary.md).
type DictationVocabulary interface {
	Vocabulary() []dictate.Term
	AddTerm(t dictate.Term) error
	EditTerm(spell string, t dictate.Term, keepMisheard bool) error
	RemoveTerm(spell string) error
	Learn(written, edited string) []dictation.Learned
}

// WatchVocabulary sends the word list, then again after every change, and heartbeats. Only the app's
// window gets it: a thread's token opens this service too, and its agent is not to read the names.
func (h *Dictation) WatchVocabulary(ctx context.Context, _ *connect.Request[v1.WatchDictationVocabularyRequest], stream *connect.ServerStream[v1.DictationVocabulary]) error {
	if !capability.CallerFromContext(ctx).Window {
		return connect.NewError(connect.CodePermissionDenied, errors.New("the vocabulary is shown in Settings → Dictation only"))
	}
	sub := bus.Subscribe[dictation.VocabularyChanged](h.bus, watchBuffer)
	defer sub.Close()
	send := func() error { return stream.Send(vocabularyToProto(h.store.Vocabulary())) }
	if err := send(); err != nil {
		return err
	}
	beat := newHeartbeat(h.beat)
	defer beat.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-beat.C():
			beat.Reset()
			if err := stream.Send(&v1.DictationVocabulary{Heartbeat: &v1.StreamHeartbeat{}}); err != nil {
				return err
			}
		case _, ok := <-sub.C():
			if !ok {
				return nil
			}
			for len(sub.C()) > 0 {
				<-sub.C()
			}
			beat.Reset()
			if err := send(); err != nil {
				return err
			}
		}
	}
}

// AddTerm adds a term, or misheard forms to one.
func (h *Dictation) AddTerm(_ context.Context, req *connect.Request[v1.AddDictationTermRequest]) (*connect.Response[v1.AddDictationTermResponse], error) {
	if err := h.store.AddTerm(termFromProto(req.Msg.GetTerm())); err != nil {
		return nil, vocabularyError(err)
	}
	return connect.NewResponse(&v1.AddDictationTermResponse{}), nil
}

// EditTerm puts a term in another's place.
func (h *Dictation) EditTerm(_ context.Context, req *connect.Request[v1.EditDictationTermRequest]) (*connect.Response[v1.EditDictationTermResponse], error) {
	if err := h.store.EditTerm(req.Msg.GetSpelling(), termFromProto(req.Msg.GetTerm()), req.Msg.GetKeepMisheard()); err != nil {
		return nil, vocabularyError(err)
	}
	return connect.NewResponse(&v1.EditDictationTermResponse{}), nil
}

// RemoveTerm takes a term off the list.
func (h *Dictation) RemoveTerm(_ context.Context, req *connect.Request[v1.RemoveDictationTermRequest]) (*connect.Response[v1.RemoveDictationTermResponse], error) {
	if err := h.store.RemoveTerm(req.Msg.GetSpelling()); err != nil {
		return nil, vocabularyError(err)
	}
	return connect.NewResponse(&v1.RemoveDictationTermResponse{}), nil
}

// maxCorrections bounds what one LearnCorrections call reads: a message has a few dictated texts.
const maxCorrections = 50

// LearnCorrections learns from the texts the user corrected. It says nothing of why it learned
// nothing, and only the app's window gets to ask: the answer tells what the list has.
func (h *Dictation) LearnCorrections(ctx context.Context, req *connect.Request[v1.LearnDictationCorrectionsRequest]) (*connect.Response[v1.LearnDictationCorrectionsResponse], error) {
	if !capability.CallerFromContext(ctx).Window {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("only the app's window teaches dictation"))
	}
	out := &v1.LearnDictationCorrectionsResponse{}
	texts := req.Msg.GetCorrections()
	for _, c := range texts[:min(len(texts), maxCorrections)] {
		for _, l := range h.store.Learn(c.GetWritten(), c.GetEdited()) {
			learned := &v1.LearnedDictationTerm{Spelling: l.Spell}
			if l.Before != nil {
				learned.Before = termToProto(*l.Before)
			}
			out.Learned = append(out.Learned, learned)
		}
	}
	return connect.NewResponse(out), nil
}

func vocabularyError(err error) error {
	switch {
	case errors.Is(err, dictation.ErrTermInvalid):
		return connect.NewError(connect.CodeInvalidArgument, err)
	case errors.Is(err, dictation.ErrTermUnknown):
		return connect.NewError(connect.CodeNotFound, err)
	case errors.Is(err, dictation.ErrTermTaken), errors.Is(err, dictation.ErrVocabularyFull):
		return connect.NewError(connect.CodeFailedPrecondition, err)
	}
	return connect.NewError(connect.CodeInternal, err)
}

// vocabularyToProto is the list with the newest term first.
func vocabularyToProto(terms []dictate.Term) *v1.DictationVocabulary {
	out := &v1.DictationVocabulary{}
	for _, t := range slices.Backward(terms) {
		out.Terms = append(out.Terms, termToProto(t))
	}
	return out
}

func termToProto(t dictate.Term) *v1.DictationTerm {
	return &v1.DictationTerm{Spelling: t.Spell, Misheard: t.Misheard, Learned: t.Learned}
}

func termFromProto(t *v1.DictationTerm) dictate.Term {
	return dictate.Term{Spell: t.GetSpelling(), Misheard: t.GetMisheard()}
}
