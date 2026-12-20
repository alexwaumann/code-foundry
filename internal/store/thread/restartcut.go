package thread

import (
	"context"
	"time"
)

// Turns a daemon stop cut (docs/notes/ember-fixes-2-wakes.md).
//
// A stop (or the daemon's death) leaves a busy thread error "interrupted" and its next
// message starts with the restart note (resumenote.go). Two refinements:
//
//   - A turn that had filed its final report (done, failed or blocked) after its last
//     message finished its work; only its last words were cut. It ends needs attention
//     "finished", with no resume note: shutdown (runner.reportedAtStop) for a clean
//     stop, whose settle wake the stop suppresses and the restart delivers; New
//     (reportedAtLoad) for a daemon that died, whose subscribers the restart tells the
//     same way (planRestartWakes, restartInput.reported).
//   - A thread whose own turn the stop cut gets the restart notice even with no
//     subscriptions of its own, when the turn was the user's (its last message is not a
//     wake) and no one else hears about it (no subscription fires about it): the turn
//     would otherwise sit cut until the user noticed (subscriptions_restart.go).

// reportCoversTurn reports whether rep is a final report (done, failed, blocked) filed
// at or after the last top-level user message in items: the turn it ended had done its
// work. False without a user message.
func reportCoversTurn(rep Report, items []Item) bool {
	if !rep.Status.final() {
		return false
	}
	last, ok := lastUserMessage(items)
	return ok && !rep.At.Before(last.CreatedAt.Truncate(time.Millisecond))
}

// lastUserMessage is the last top-level user message in items.
func lastUserMessage(items []Item) (Item, bool) {
	for i := len(items) - 1; i >= 0; i-- {
		if it := items[i]; it.Kind == KindUserMessage && it.ParentToolUseID == "" {
			return it, true
		}
	}
	return Item{}, false
}

// lastReadUserMessage is the last top-level user message in items that Claude read: not
// one still queued or never delivered (Queued, Unsent), as lastTurn skips them. A
// restart notice quotes it: the messages queued behind a cut turn sort after the one it
// was handling (restartWakes.ownTurn).
func lastReadUserMessage(items []Item) (Item, bool) {
	for i := len(items) - 1; i >= 0; i-- {
		if it := items[i]; it.Kind == KindUserMessage && it.ParentToolUseID == "" && !it.Queued && !it.Unsent {
			return it, true
		}
	}
	return Item{}, false
}

// cutTurnUndelivered counts the user's own messages (userOwn) of the turn items end in
// that Claude never got: queued behind it when the stop cut it, or left not sent
// (Queued, Unsent). It walks back from the end over the cut turn only: past the turn end
// the stop wrote for it (synthetic, at most one), to the turn end or fork note before
// it, so a message an earlier turn left not sent (a manual Interrupt) is not counted.
// The notice says how many, and never resends or quotes them: the timeline still offers
// Re-send for each.
func cutTurnUndelivered(items []Item) int {
	n, skipped := 0, false
	for i := len(items) - 1; i >= 0; i-- {
		it := items[i]
		if it.ParentToolUseID != "" {
			continue
		}
		if it.Kind == KindTurnEnd && isSynthTurn(it.Turn) && !skipped {
			skipped = true
			continue
		}
		if it.Kind == KindTurnEnd || isForkNote(it) {
			break
		}
		skipped = true // the turn end the stop wrote is the last item, or there is none
		if it.Kind == KindUserMessage && (it.Queued || it.Unsent) && userOwn(it) {
			n++
		}
	}
	return n
}

// reportedAtLoad reports whether row s, live when the daemon died and busy then (midTurn),
// had filed its final report after its last message: New loads it finished, not
// interrupted. Its items are read only when the report could qualify.
func reportedAtLoad(ctx context.Context, m *Manager, s Thread) bool {
	if !s.Report.Status.final() || s.Status != StatusBusy {
		return false
	}
	items, err := loadItems(ctx, m.opts.DB, s.ID)
	if err != nil {
		m.log.Warn("read the items of a thread the daemon lost", "thread", s.ID, "err", err)
		return false
	}
	return reportCoversTurn(s.Report, items)
}

// unaskLoaded takes the request off the status of row s as New loads it: a question or a
// permission prompt dies with the process that asked, so nothing can answer it and a thread
// left showing one would need the user for good. A row live when the daemon died was busy
// under it while its turn is open, as a clean stop reads it (shutdown drops the pending
// requests first), so it goes on as a cut turn. Otherwise no turn was cut (a worker's
// question passed up by a lead whose turn had ended, or a row that kept the request after
// the process was gone): the finished turn the request stood over, as unwaitLoaded.
func (m *Manager) unaskLoaded(ctx context.Context, s *Thread) {
	if s.Status != StatusNeedsAttention || !isRequestReason(s.StatusReason) {
		return
	}
	s.Status, s.StatusReason = StatusNeedsAttention, "finished"
	if s.State == StateDisconnected {
		return
	}
	items, err := loadItems(ctx, m.opts.DB, s.ID)
	if err != nil {
		m.log.Warn("read the items of a thread the daemon lost", "thread", s.ID, "err", err)
	}
	if _, _, open := openTurn(items); open || err != nil {
		s.Status, s.StatusReason = StatusBusy, "working"
	}
}
