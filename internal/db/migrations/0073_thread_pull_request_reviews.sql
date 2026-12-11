-- Linked pull requests that are reviews (internal/store/thread/prlink_review.go): a row
-- when pr.task review-request handed the thread its link (thread_pull_requests, same
-- thread_id and url) to review. Its presence is the link's role 'review', orthogonal to
-- the link's source and never on a 'child' copy up the CreatedBy chain. head_sha is the
-- pull request's head commit at the latest hand-off, reviewed_at its time (unix ms).
-- Additive: no link is a review until a hand-off. Its own table rather than columns on
-- thread_pull_requests, so the way back from 0061 can drop it with IF EXISTS and stays
-- safe to run twice (as 0066).
CREATE TABLE thread_pull_request_reviews (
    thread_id   TEXT NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
    url         TEXT NOT NULL,
    head_sha    TEXT NOT NULL DEFAULT '',
    reviewed_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (thread_id, url)
);
