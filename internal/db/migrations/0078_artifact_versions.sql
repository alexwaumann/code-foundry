-- Saved artifacts and their versions (internal/store/artifact versions.go).
-- Additive: new columns with defaults and new tables. 0076 is not touched.
--
-- saved: the user put it in the library, so it stays when no thread links it any more.
-- current_version is the number of the version that the file is set to, 0 before the
-- first save. last_version is the highest number given, so that a number is never given
-- twice once older versions are gone.
ALTER TABLE artifacts ADD COLUMN saved INTEGER NOT NULL DEFAULT 0;
ALTER TABLE artifacts ADD COLUMN current_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE artifacts ADD COLUMN last_version INTEGER NOT NULL DEFAULT 0;

-- A version is a copy of the artifact's files, kept read-only in
-- <home>/artifact-versions/<artifact_id>/<number>/<position>/<name>. thread_id is the thread
-- whose turn made it, '' for none; it stays when that thread is removed, so it is no key.
-- files is JSON, one entry for each of the artifact's files in order:
-- {"name", "size", "mode", "sha256"}, with sha256 '' for a file that was missing.
CREATE TABLE artifact_versions (
    artifact_id TEXT NOT NULL REFERENCES artifacts (id) ON DELETE CASCADE,
    number      INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,          -- unix ms
    size        INTEGER NOT NULL,          -- bytes, all files
    thread_id   TEXT NOT NULL DEFAULT '',
    files       TEXT NOT NULL,
    PRIMARY KEY (artifact_id, number)
);

-- A change of the artifact's files to an earlier version that has begun and not ended:
-- temps are the absolute paths, JSON, of the files that were written beside them and
-- swapped in. What one of them holds after a crash is kept as a version if it is new, then
-- the file is removed (Store.recover).
CREATE TABLE artifact_swaps (
    id          INTEGER PRIMARY KEY,
    artifact_id TEXT NOT NULL,
    number      INTEGER NOT NULL,
    temps       TEXT NOT NULL,
    started_at  INTEGER NOT NULL           -- unix ms
);
