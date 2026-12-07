-- Threads on a retired model move to its replacement (internal/model retired: the
-- family's model the registry lists now), so a thread's next start or resume passes a
-- --model the app offers and shows its label. threads.model is the model the thread asks
-- for; what actually ran (thread_usage, usage_retired, usage_runs, context_model) is
-- history keyed on Claude's own ids and stays as it is. Idempotent: running it again
-- changes nothing.
UPDATE threads SET model = CASE model
    WHEN 'claude-opus-4-8[1m]'   THEN 'claude-opus-5-5[1m]'
    WHEN 'claude-opus-4-7[1m]'   THEN 'claude-opus-5-5[1m]'
    WHEN 'claude-sonnet-5[1m]'   THEN 'claude-sonnet-5-5[1m]'
    WHEN 'claude-sonnet-4-6[1m]' THEN 'claude-sonnet-5-5[1m]'
END
WHERE model IN ('claude-opus-4-8[1m]', 'claude-opus-4-7[1m]', 'claude-sonnet-5[1m]', 'claude-sonnet-4-6[1m]');
