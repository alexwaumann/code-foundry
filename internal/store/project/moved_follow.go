package project

import (
	"context"
	"database/sql"
	"errors"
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
	rows, err := g.db.QueryContext(ctx, `SELECT project_id FROM project_moves_following ORDER BY project_id`)
	if err != nil {
		return fmt.Errorf("project: moves to follow: %w", err)
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return fmt.Errorf("project: moves to follow: %w", err)
		}
		ids = append(ids, id)
	}
	_ = rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("project: moves to follow: %w", err)
	}
	for _, id := range ids {
		g.followLocked(context.WithoutCancel(ctx), id)
	}
	return nil
}

// follow has the follower follow what project id's move still to follow says, on a context its
// caller cannot end. With none set yet, the move stays recorded for FollowMoves.
func (g *Git) follow(ctx context.Context, id string) {
	g.followMu.Lock()
	defer g.followMu.Unlock()
	if g.follower != nil {
		g.followLocked(context.WithoutCancel(ctx), id)
	}
}

// followLocked runs the follower for what project id's row says is still to follow, and clears
// it, unless a later move replaced it meanwhile. Not the (from, to) of one call: two locates close
// together may come here in the other order, and the row has the whole way (from the first folder
// to the last); the second finds no row and does nothing. g.followMu is held.
func (g *Git) followLocked(ctx context.Context, id string) {
	var from, to string
	err := g.db.QueryRowContext(ctx, `SELECT from_path, to_path FROM project_moves_following WHERE project_id = ?`, id).Scan(&from, &to)
	if errors.Is(err, sql.ErrNoRows) {
		return // followed already
	}
	if err != nil {
		g.log.Warn("read a move to follow", "id", id, "err", err)
		return
	}
	g.follower(ctx, id, from, to)
	if _, err := g.db.ExecContext(ctx, `DELETE FROM project_moves_following WHERE project_id = ? AND to_path = ?`, id, to); err != nil {
		g.log.Warn("clear a followed move", "id", id, "to", to, "err", err)
	}
}
