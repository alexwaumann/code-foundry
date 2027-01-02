-- The items that can show a change's undo, a theme card and a changes item (internal/store/thread
-- undone.go), so that marking one reads those rather than every item of every thread. Additive:
-- an index. The query names the kinds as these same literals, which a partial index needs.
CREATE INDEX thread_items_undo_kinds ON thread_items (thread_id) WHERE kind IN ('theme', 'changes');
