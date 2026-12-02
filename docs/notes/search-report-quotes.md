# Search report quotes: fewer refusals that were the app's fault

A review of an agent's search runs in a user's sessions found `code-foundry search report`
refused for three reasons the run could not easily see. The quote rules of
`search-5-agent-daemon.md` stand: the stored quote is the verbatim rendered span the GUI
anchors, and a quote that is not in the message is still refused.

## What changed

* **`[subagent]` in `thread read`.** `FormatThreadItems` (both `thread read` and
  `thread items`) now tags a subagent's item `[subagent]` after its `#N`, as well as
  indenting it: `    #3 [subagent] claude: …`. Four spaces alone did not tell the run that
  the message was out of search's scope, so it quoted one and was refused. The refusal
  now names the tag and says to quote the main thread's own message instead, and the
  run's prompt says the same where it describes `thread read`. CLI text only: neither
  verb is in the palette, and the GUI never shows this log. The search step parser
  (`readOrdinal`, `^\s*#(\d+) `) still reads tagged lines; nothing else parses the log.
* **Length on the stored quote.** `MaxQuoteRunes` (300) was checked on the raw quote, so
  `**` and backticks counted and a quote that read well under 300 was refused. Now the
  stored (rendered) quote is measured; past 300 it is cut at its last space within the
  limit (`trimQuote`; a hard cut at 300 when there is no space between 12 and 300), which
  is a prefix of the stored span and so still reads in the message. The hit is accepted and
  `search report` says it was trimmed and prints what was kept
  (`ReportSearchHitResponse.quote_trimmed`; `Hit.QuoteTrimmed` is never stored). The raw
  quote is capped at `MaxQuoteInputRunes` (3000) before any matching, with a clear error.
  `indexRunes` now uses `strings.Index` (linear for long needles) instead of a nested loop.
* **Mixed markdown.** One more stage in `quoteSpan`, last: the reply's rendered text in
  `quoteForm` on both sides. It matches a quote that drops a list's bullets or a table's
  pipes (the rendered text has none) but keeps `**`, backticks or a raw link (quoteForm
  drops them). The reverse (bullets or pipes kept, `**`/backticks dropped) already matched
  through the flattened raw text in quoteForm; the tests now pin it. Only for a reply
  (a user's message is not markdown). What is stored does not change: the matched span,
  rendered.

## Decisions

* The new stage is tried last, so a quote that matched before matches the same span.
* No stage strips bullets or pipes from the quote itself: that would accept a quote whose
  own words differ from the message ("a - b" for "a b"). No case needed it.
* Trimming rather than refusing a long quote: the run spends no turn, and the GUI still
  anchors the stored quote. The trimmed hit keeps the quote's start, the part the run
  chose to lead with.
* The cap on raw input (3000) is generous: ten times the limit, enough for markers, links
  and a whole paragraph.

## Gotchas

* Running Go tests outside make needs the cgo env the Makefile exports (pkg-config path to
  the libghostty-vt cache, `CGO_CPPFLAGS` with the pin keys).

## Verified end to end

Scratch daemon (`CODE_FOUNDRY_HOME=/tmp/cfsq-home`; a home under the session scratch
directory was refused, its socket path over macOS's 103 bytes), `threads.default_model` and
`models.utility` `claude-haiku-5-5[1m]`. One thread without a project ran an Agent call and
replied with a fixed message (a list with bold, inline code and a link, a GFM table, and a
long paragraph): 8 s, $0.0065.

* `thread read --full` printed the subagent's item as
  `    #4 [subagent] tool SubagentHandback [done] {...}` under the Agent call.
* Three agent searches ($0.0017 each, 6–7 s), with `search report` called by hand while
  each ran:
  * a 366-character quote of the paragraph (with `**`), over 300 as it reads: accepted,
    "the quote was too long, so it was trimmed at a word to its first 296 characters: …";
  * ``**Do not refetch** on CI reruns. Keep the `etag` between polls`` (bullets dropped):
    accepted, stored `Do not refetch on CI reruns. Keep the etag between polls`;
  * `` `poll_interval` **30s** `max_retries` 5 `` (pipes dropped): accepted, stored
    `poll_interval 30s max_retries 5`;
  * the subagent's `#4`: refused with the new wording; the same mixed quote with one word
    changed: refused ("does not occur"); a 3999-character quote: refused before matching.
* The first search's own run tried `#6` after the hand report and was told it was hit [1]
  already (one hit per item per search), so each mixed quote got its own search.
* Cleanup: `search clear`, the thread archived, the daemon stopped by its PID, the
  thread's transcript and subagent directory deleted, the scratch home removed.
