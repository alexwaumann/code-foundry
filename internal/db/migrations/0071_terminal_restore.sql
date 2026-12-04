-- What a shell terminal was doing, for its restore after a daemon restart
-- (internal/termsave, docs/notes/terminal-restore.md). A new table only: a database without
-- rows restores nothing, as before. The layout glue keeps one row per shell the layout holds
-- (a tab, a remembered tab of a closed thread) and per quick shell, written a moment after
-- its folder or foreground command changes, and deletes a row once nothing would restore it.
CREATE TABLE terminal_restore (
    terminal_id TEXT PRIMARY KEY,          -- the terminal as the layout's tab names it
    labels      TEXT NOT NULL DEFAULT '{}', -- JSON: its termlabel set (shell, quick, free, its thread)
    cwd         TEXT NOT NULL DEFAULT '',  -- the folder its shell was last in
    foreground  TEXT NOT NULL DEFAULT '',  -- the command in its foreground; '' at the prompt
    updated_at  INTEGER NOT NULL           -- unix ms
);
