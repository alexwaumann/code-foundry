-- What threads asked the app to do and the user has to allow first (internal/store/request).
-- New tables only.
--
-- requests: one row from the asking until its thread was told how it ended. ask is what the
-- user is shown and exactly what is carried out on a yes (JSON), so a change of files or
-- settings meanwhile changes neither. state is pending, running, or over, and then outcome is
-- what the thread is still to be told (JSON). A row goes with its thread.
--
-- request_allowances: what the user allowed for the rest of a thread: a digest of the action
-- and its arguments.
CREATE TABLE requests (
    id          TEXT PRIMARY KEY,
    thread_id   TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    ask         TEXT NOT NULL,
    state       TEXT NOT NULL,
    terminal_id TEXT NOT NULL DEFAULT '',
    outcome     TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL -- unix ms
) STRICT;

CREATE INDEX requests_thread ON requests (thread_id);

CREATE TABLE request_allowances (
    thread_id  TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    digest     TEXT NOT NULL,
    created_at INTEGER NOT NULL, -- unix ms
    PRIMARY KEY (thread_id, digest)
) STRICT;
