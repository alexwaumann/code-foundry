package gh

import (
	"sync/atomic"
)

// The order of answers. A read lane request overlaps with a poll, so the order they were
// sent in does not say which of them GitHub answered first: a poll sent before a read can
// have the later state. Each cache of details therefore remembers the newest state that
// GitHub has told it of a pull request, and a copy that lands is compared with that.
//
// updatedAt decides where it can. It has steps of a second, and checks and mergeability
// change without it, so two answers with the same updatedAt can still differ. Which of them
// is older is then unknown, but only if the two requests overlapped: one sent after the
// other was answered is the later one.

// seenState is the newest state of one pull request that GitHub has told.
type seenState struct {
	hotNode // MergeStateStatus and Mergeable are empty when the answer did not have them
	// moved is the highest request sequence of a poll that saw the pull request move. What
	// was asked before that is old.
	moved uint64
	// sent is the last request sent when this state was applied: the ones up to it overlapped
	// with its request, or came before.
	sent uint64
	// refused is the last request sent when a copy with an earlier updatedAt was first found
	// old. A copy asked for later is taken as it is, so one that never catches up costs one
	// more request and no loop.
	refused uint64
	// doubt is the last request sent when an answer that overlapped with this state was found
	// to differ from it at the same updatedAt. Which is newer is unknown, so every answer up
	// to there is worth no more than doubted, also one that agrees with either.
	doubt   uint64
	doubted verdict
}

// lastSeen is the newest state of each pull request, for a cache that guards it with its
// lock. The zero value is ready to use.
type lastSeen struct {
	m map[fullKey]*seenState
	// reqSeq is Store.reqSeq; nil counts as nothing sent.
	reqSeq *atomic.Uint64
}

// verdict is what a copy that lands is worth, the best first.
type verdict int

const (
	copyCurrent   verdict = iota
	copyOldChecks         // the checks may be old, the rest is current
	copyOld
)

// note records that the request seq told h of k. moved: it was a poll that saw k move.
func (l *lastSeen) note(k fullKey, h hotNode, seq uint64, moved bool) {
	if seq == 0 {
		return
	}
	st, ok := l.m[k]
	if !ok {
		if l.m == nil {
			l.m = map[fullKey]*seenState{}
		}
		st = &seenState{}
		l.m[k] = st
	}
	if moved {
		st.moved = max(st.moved, seq)
	}
	if h.fp.UpdatedAt.Before(st.fp.UpdatedAt) {
		return
	}
	if h.fp.UpdatedAt.After(st.fp.UpdatedAt) {
		st.refused, st.doubt, st.doubted = 0, 0, copyCurrent
	}
	st.hotNode, st.sent = h, l.lastSent(seq)
	l.prune(k)
}

func (l *lastSeen) lastSent(seq uint64) uint64 {
	if l.reqSeq == nil {
		return seq
	}
	return max(seq, l.reqSeq.Load())
}

// judge compares p, the answer to the request seq, with the newest state of k.
func (l *lastSeen) judge(k fullKey, p PullRequest, seq uint64) verdict {
	st, ok := l.m[k]
	switch {
	case !ok || seq == 0:
		return copyCurrent
	case seq < st.moved:
		return copyOld
	case p.UpdatedAt.IsZero() || p.UpdatedAt.After(st.fp.UpdatedAt):
		return copyCurrent
	case p.UpdatedAt.Before(st.fp.UpdatedAt):
		if st.refused == 0 {
			st.refused = l.lastSent(seq)
		}
		if seq <= st.refused {
			return copyOld
		}
		return copyCurrent
	case p.State != st.fp.State || p.HeadSHA != st.fp.HeadSHA || st.metaDiffers(p):
		return l.overlapped(st, seq, copyOld)
	}
	return l.judgeChecks(k, p, seq)
}

// judgeChecks is judge for the checks of p alone.
func (l *lastSeen) judgeChecks(k fullKey, p PullRequest, seq uint64) verdict {
	st, ok := l.m[k]
	if !ok || seq == 0 || p.HeadSHA != st.fp.HeadSHA || !p.UpdatedAt.Equal(st.fp.UpdatedAt) {
		return copyCurrent
	}
	if st.fp.HasChecks && p.Checks != st.fp.Checks {
		return l.overlapped(st, seq, copyOldChecks)
	}
	return l.overlapped(st, seq, copyCurrent)
}

// overlapped is the verdict on the answer to the request seq that has st's updatedAt and is
// worth worth if it overlapped with st, and is current if it was sent after st was known.
func (l *lastSeen) overlapped(st *seenState, seq uint64, worth verdict) verdict {
	if worth != copyCurrent && seq <= st.sent {
		if seq > st.doubt {
			st.doubted = copyCurrent // an earlier doubt is settled
		}
		st.doubt, st.doubted = l.lastSent(seq), max(st.doubted, worth)
	}
	if seq <= st.doubt {
		return st.doubted
	}
	return copyCurrent
}

// metaDiffers reports whether p has another draft state or mergeability than h. GitHub
// drops a mergeability it knew to UNKNOWN while it computes it again, which says nothing.
func (h hotNode) metaDiffers(p PullRequest) bool {
	if h.Mergeable == "" || h.Mergeable == MergeableUnknown || h.MergeStateStatus == "UNKNOWN" {
		return false
	}
	return !hotMetaEqual(p, h)
}

// prune drops the states applied longest ago beyond 4 times fullCacheMax, but never keep's.
func (l *lastSeen) prune(keep fullKey) {
	if len(l.m) <= fullCacheMax*4 {
		return
	}
	for len(l.m) > fullCacheMax*2 {
		var oldest fullKey
		first := true
		for k, st := range l.m {
			if k != keep && (first || st.sent < l.m[oldest].sent) {
				oldest, first = k, false
			}
		}
		delete(l.m, oldest)
	}
}

// stateOf is the state that a read of p told.
func stateOf(p PullRequest) hotNode {
	return hotNode{
		fp: prFingerprint{
			ID: p.ID, Repo: p.Repo, Number: p.Number, UpdatedAt: p.UpdatedAt, State: p.State, HeadSHA: p.HeadSHA,
			HasChecks: true, Checks: p.Checks,
		},
		Draft: p.Draft, Mergeable: p.Mergeable, MergeStateStatus: p.MergeStateStatus,
	}
}
