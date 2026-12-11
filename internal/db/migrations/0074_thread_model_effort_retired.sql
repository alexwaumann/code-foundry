-- Threads on Haiku 4.5, which the model registry retired, move to Sonnet 5.5 (its
-- replacement in internal/model retired: not Haiku 5.5, which some users' setups cannot
-- run yet), and threads at the effort level max, which the app no longer offers, move to
-- xhigh (internal/model retiredEfforts). So a thread's next start or resume passes a
-- --model and an --effort the app offers and shows their labels, as 0072 did for the
-- models retired before. threads.model and threads.effort are what the thread asks for;
-- what actually ran (thread_usage, usage_retired, thread_agent_runs' model and effort,
-- context_model) is history and stays as it is. Idempotent: running it again changes
-- nothing.
UPDATE threads SET model = 'claude-sonnet-5-5[1m]' WHERE model = 'claude-4.5-haiku[1m]';
UPDATE threads SET effort = 'xhigh' WHERE effort = 'max';
