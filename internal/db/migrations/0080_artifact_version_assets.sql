-- The files beside a page that a version of it keeps (internal/store/artifact assets.go), in
-- <home>/artifact-versions/<artifact_id>/<number>/0/<path below the page's folder>.
-- Additive: versions from before have none, and open as they did.
--
-- assets is JSON, one entry for each file kept: {"path", "size", "sha256"}, path
-- slash-separated below the page's folder. assets_missing is how many files that the page
-- loads the version could not keep.
ALTER TABLE artifact_versions ADD COLUMN assets TEXT NOT NULL DEFAULT '[]';
ALTER TABLE artifact_versions ADD COLUMN assets_missing INTEGER NOT NULL DEFAULT 0;
