-- A thread that a sandboxed thread started is sandboxed too, whatever the settings of its
-- project say (internal/store/thread/private.go). Existing rows start as their settings say.
ALTER TABLE threads ADD COLUMN sandboxed INTEGER NOT NULL DEFAULT 0;
