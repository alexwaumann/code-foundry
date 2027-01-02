-- Where a located project lives now (internal/store/project/moved.go). A project's id is the
-- hash of the folder it was added at; after project.locate it keeps that id at another folder.
-- The row outlives the project's removal (no reference to projects), so that adding its folder
-- again gives the old id back, and so its threads, while a project added at the folder it left
-- gets another id. No row when the project is in the folder its id was worked out from.
CREATE TABLE project_moves (
    project_id TEXT PRIMARY KEY,
    path       TEXT NOT NULL UNIQUE
) STRICT;

-- A move whose followers (the threads, Claude's trust, the tabs: internal/daemon/moved.go) have
-- not run yet: written in the move's own transaction and removed once they ran, so that a daemon
-- that stopped between the two has them follow at its next start. A second move before they ran
-- keeps the first from_path. They match by path, so running them again is harmless.
CREATE TABLE project_moves_following (
    project_id TEXT PRIMARY KEY,
    from_path  TEXT NOT NULL,
    to_path    TEXT NOT NULL
) STRICT;
