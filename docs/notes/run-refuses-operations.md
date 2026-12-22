# cf.run refuses what cf.invoke and cf.read do

An HTML page had two ways to do one thing: `cf.run("thread.open", …)` took the command's flags and
left the user where they were, `cf.invoke("thread.open", …)` took the operation's arguments and took
the user there. A name that means two sets of arguments cannot be promised for 1.x, so in a page a
name now has one: `cf.run` answers `invalid` for a page operation and names the call that does it.

- **Where.** `runsAsOperation` in `gui/frontend/src/lib/bridge.ts`, from the generated list of
  operations. The host leaves these names out of what `cf:ready` lists, so the page's own check for a
  click does not answer first with `gesture`. The operations that only an installed plugin's page may
  call are none for an HTML page: their commands still run.
- **What a page writes is checked too.** `view.inline` and `page.check` warn about a literal
  `cf.run("<operation>")` in the same words, in Go and in the mock. A test holds the skill's own calls
  to it.
- **Focus.** `focus: false` on `thread.open`, `terminal.open` and `terminal.new` opens the tab and
  leaves the user where they are, as `cf.run` did without `focus`. Without it they go there if they
  clicked, as before. There is no way for a page to move the user without a click.
- **`run` of `terminal.new`** types a command line into the new shell. An HTML page had that through
  `cf.run`, and its trust question says that it can run programs. A plugin's page is refused it: one
  without a program of its own would run any, which nobody was asked about when it was installed.
- **What the operations do not have** is what a command line needs and a page has another way for:
  several ids at once (`Promise.all`), where a tab opens (the layout verbs), "all" where leaving out
  the id says it, a forced refresh (`plugin.update` and `skill.refresh` do it), following a log (a watch).
- **A rate limit is `unavailable`** in `cf.run` as in the CLI and the reads. Connect has one code for
  that and for a size limit, so what is over a size limit now carries `too-large` as a detail
  (`tooLarge` in `internal/api/data.go`): a fetched answer, a page's storage, a plugin's preferences.
  The CLI reads the same detail.
- The mock's `thread.archive` always archived, whatever `archived` said. It now does as the daemon.
