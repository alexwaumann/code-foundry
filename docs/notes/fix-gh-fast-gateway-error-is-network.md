# fix(gh): a gateway error that comes back at once is the network

Follow-up to `fix-gh-poll-split-slow-searches.md`. That fix was measured on the
development machine; the report it answers came from a machine on a corporate network
whose log could not be read. A 502 there may be GitHub's 10s query limit, or it may be a
proxy or VPN gateway that cannot reach GitHub yet after a reconnect. This covers the
second without knowing which it is.

## What was wrong

Every 502 and 504 was `ErrServerTimeout`: "GitHub ran out of time computing the query".
For one that a proxy sent that is the wrong answer three times over:

- the poll retried at once asking for less (halved searches, now a split poll), which
  cannot help;
- then it backed off on the poll's own counter, 1 minute doubling to 15, so the page
  could show the error for up to 15 minutes after the network was back;
- and it was not a network pause, so wake recovery (`sleepwake.go`), which clears only
  `ErrNetwork` pauses, left it alone. A VPN reconnect is not a wake anyway.

## Decisions

- **GitHub's query timeout takes its 10s** (measured 10.4-10.7s). A 502 or 504 whose
  answer took under `gatewayTimeoutFloor` (5s) is `ErrNetwork`: the network backoff (15s
  first, doubling), cleared by a wake, no halving and no split. The message says how long
  it took (`Bad Gateway (HTTP 502) after 200ms`), which is the fact that tells the two
  apart in a report.
- **5s, not 9s**: nothing GitHub does on purpose answers 502 between 5 and 10s, and a slow
  proxy that takes a few seconds to give up is still under it. At or over 5s it stays the
  query timeout, as before.
- **520-530 are `ErrNetwork`.** GitHub does not send them; a CDN or proxy does, when it
  gets nothing from its origin. They were unclassified (the poll's 15 minute backoff).
- **Unmeasured stays as it was.** `httpResult.took` is zero for results built without a
  send (tests, the fakes): a 502 is then the query timeout.
- For a mutation both errors already mean "outcome unknown" (`pr_actions.go`), so
  nothing changes there.

## Not known

Which of the two the reporting machine hit. Its `daemon.log` lines for `"store":"gh"`
around a failure would say: the new message carries the time, and with debug logging the
`github http` line has `status`, `dur` and `proto`.
