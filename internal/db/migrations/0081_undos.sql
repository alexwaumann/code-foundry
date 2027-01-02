-- What a change took, so that it can be put back (internal/store/undo). Additive: a new table.
--
-- One row is one call of a command that can be undone. principal is who made the call, and
-- may use the undo: 'user', 'thread:<id>' or 'search:<id>'. class is exact, compensating or
-- retry. action is the button's words, label what the change did, loses what its undo does
-- not put back ('' for nothing). parts is JSON, one entry for each thing the change touched:
-- {"id", "data"}, data of the command's own shape. state is pending, live, running, used or
-- expired. expires_at is 0 for an undo that lasts as long as what it puts back; ended_at is
-- when it was used or expired, 0 before. Times are unix ms.
CREATE TABLE undos (
    id         TEXT PRIMARY KEY,
    command    TEXT NOT NULL,
    principal  TEXT NOT NULL,
    class      TEXT NOT NULL,
    action     TEXT NOT NULL,
    label      TEXT NOT NULL,
    loses      TEXT NOT NULL DEFAULT '',
    parts      TEXT NOT NULL,
    state      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL DEFAULT 0,
    ended_at   INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX undos_state ON undos (state, principal);
