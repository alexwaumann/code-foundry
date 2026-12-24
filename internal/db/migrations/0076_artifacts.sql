-- Artifacts: what agents made for the user to look at and keep (internal/store/artifact).
-- Additive: empty tables, nothing existing is read or rewritten.
--
-- An artifact is found by its id. Its files are absolute paths with symlinks resolved, as
-- the volume spells them (fsx.OnDiskPath): one for a page or a document, one or more for
-- images. title is '' while the artifact goes by its file's own title, file_title.
CREATE TABLE artifacts (
    id          TEXT PRIMARY KEY,
    kind        TEXT NOT NULL,             -- 'page', 'document' or 'images'
    title       TEXT NOT NULL DEFAULT '',
    file_title  TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    icon        TEXT NOT NULL DEFAULT '',
    project_ids TEXT NOT NULL DEFAULT '[]', -- JSON: of the threads that link it, or linked it last
    created_at  INTEGER NOT NULL,          -- unix ms
    updated_at  INTEGER NOT NULL           -- unix ms: the last change of a file or of these
);
CREATE TABLE artifact_files (
    artifact_id TEXT NOT NULL REFERENCES artifacts (id) ON DELETE CASCADE,
    position    INTEGER NOT NULL,
    path        TEXT NOT NULL,
    PRIMARY KEY (artifact_id, position)
);

-- The threads that link an artifact. Nobody owns one: a thread that is removed takes only
-- its own links. off is a link that somebody took off by hand, kept so that it does not come
-- back by itself. via_thread_id is, for source 'child', the direct child it came up through.
CREATE TABLE artifact_links (
    artifact_id   TEXT NOT NULL REFERENCES artifacts (id) ON DELETE CASCADE,
    thread_id     TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    source        TEXT NOT NULL,           -- 'attach', 'edit', 'open', 'user', 'manual' or 'child'
    via_thread_id TEXT NOT NULL DEFAULT '',
    linked_at     INTEGER NOT NULL,        -- unix ms
    off           INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (artifact_id, thread_id)
);
CREATE INDEX artifact_links_thread ON artifact_links (thread_id);
