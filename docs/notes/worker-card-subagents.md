# Native subagents in the worker card

The [conversation sketches](../sketches/subagent-child-threads/index.html) cover
threads, native subagents and a mix. The inline and pinned cards share their
rows. Only a mixed card needs type labels. The icons carry routine progress,
with the state also in the accessible name. Failures and requests for input
keep their text. A mixed title uses counts joined by a plus in a narrow pane.

The parent includes direct runs in launch order. Child threads open as usual
and native runs open in the read-only view. Key rows by kind and id because
those ids come from different sources. Hide linked calls and completion notes
before building the live activity strip, keeping step counts and permission
prompts. Leave unmatched calls in the log and nested runs in their parent.

Each user message freezes the preceding card. A native run can span messages.
The daemon records the original start, latest resume and end, so a historical
card can include an idle interval before a resume. Prefer the reported duration
once complete. Activity and token updates alone leave the timeline unchanged.

The worker card and timeline tests cover ordering, snapshots, deduplication
and navigation. The WebKit subagent and worker card specs exercise the mock
daemon, narrow panes, returning to a draft and pinning while scrolling.
