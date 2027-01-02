package project

import (
	"context"
	"fmt"
)

// What follows a project's folder once Locate stored the move: the threads in it, Claude's trust
// and the open tabs (daemon/moved.go). It runs as soon as the move is stored, before Locate's
// refresh, on a context the caller cannot end, so that a call cut off during the refresh (the
// CLI's Ctrl-C, a closed window, a big repository's minute) still leaves the move whole: locating
// again would answer "already in" and bring nothing along. The move's transaction records it as
// still to follow (project_moves_following) and its end clears that, so a daemon that stopped
// between the two has it follow at the next start (FollowMoves).

// Follower is what follows a move of project projectID's folder from from to to. It matches by
// path, so running it twice for one move is harmless.
type Follower func(ctx context.Context, projectID, from, to string)

// FollowMoves sets f as what follows each move from now on, and has it follow each move stored
// before that it did not follow yet.
func (g *Git) FollowMoves(ctx context.Context, f Follower) error {
	g.followMu.Lock()
	defer g.followMu.Unlock()
	g.follower = f
	rows, err := g.db.QueryContext(ctx, `SELECT project_id, from_path, to_path FROM project_moves_following ORDER BY project_id`)
	if err != nil {
		return fmt.Errorf("project: moves to follow: %w", err)
	}
	type move struct{ id, from, to string }
	var moves []move
	for rows.Next() {
		var m move
		if err := rows.Scan(&m.id, &m.from, &m.to); err != nil {
			_ = rows.Close()
			return fmt.Errorf("project: moves to follow: %w", err)
		}
		moves = append(moves, m)
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("project: moves to follow: %w", err)
	}
	for _, m := range moves {
		g.log.Info("a move stored before the daemon stopped is followed now", "id", m.id, "from", m.from, "to", m.to)
		g.followLocked(context.WithoutCancel(ctx), m.id, m.from, m.to)
	}
	return nil
}

// follow has the follower follow the move just stored, on a context its caller cannot end. With
// none set yet, the move stays recorded for FollowMoves.
func (g *Git) follow(ctx context.Context, id, from, to string) {
	g.followMu.Lock()
	defer g.followMu.Unlock()
	if g.follower != nil {
		g.followLocked(context.WithoutCancel(ctx), id, from, to)
	}
}

// followLocked runs the follower for a move and clears it as followed, unless a later move of the
// project replaced it meanwhile. g.followMu is held.
func (g *Git) followLocked(ctx context.Context, id, from, to string) {
	g.follower(ctx, id, from, to)
	if _, err := g.db.ExecContext(ctx, `DELETE FROM project_moves_following WHERE project_id = ? AND to_path = ?`, id, to); err != nil {
		g.log.Warn("clear a followed move", "id", id, "to", to, "err", err)
	}
}
