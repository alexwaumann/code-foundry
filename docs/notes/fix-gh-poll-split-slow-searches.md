# fix(gh): split the poll while GitHub's searches are slow

A user kept seeing `github timed out computing the query: Bad Gateway (HTTP 502)` with
"last poll failed" on the Pull requests page after coming back to the machine, for many
minutes at a time.

## What happened

- The poll is one GraphQL request: the viewer, the tracked repositories and the four
  dashboard searches. GitHub gives a request about 10s of server time and runs its
  searches one after another.
- A search normally takes ~0.4s. Measured while it was failing (2026-12-02, 09:03-09:17):
  every search took 3-5s, **whatever it found and
  however few results it asked for** (3.3s for a search with no results at `first: 10`;
  0.9-1.3s for a `first: 0` count). Four of them are 12s or more: a 502 at 10.4s, every
  time. The daemon log shows the same clusters on earlier days, all between 07:00 and
  10:00 local, which is when the machine is opened again; one lasted 90 minutes. Whether
  GitHub is slow for everyone then or only for an account it has not served for hours is
  not known.
- The store answered a timeout by halving the searches (50, 25, 12, 10) and retrying.
  That is the answer to a request that is slow because it returns a lot, which this was
  not: three more 502s, then the poll's own backoff (1, 2, 4 ... 15 minutes), with the
  error on the page the whole time. The halved sizes stuck until the daemon restarted,
  so the lists stayed cut to 10 after GitHub was fast again.
- Not the connection: the requests reached GitHub and it answered. Wake recovery
  (`sleepwake.go`) worked; the first poll after it is simply the one that meets the slow
  searches.

## Decisions

- **A timeout splits the poll** (`poll_split.go`): the viewer and repositories in one
  request, then one request per search, then the stats counts four per request. Each gets
  its own 10s. The answers are merged into one object and decoded by the same code, so
  nothing after the request knows. The retry is immediate, as the halving retry was.
- **Halving is the second answer**, for a single search that takes 10s on its own, and
  the sizes go back to full when the poll is one request again.
- **Split before failing, rejoin by measurement.** An unsplit request that took more than
  7s splits the next one. A split poll whose requests took under 5s together makes the
  next one a single request. Only request time counts, not the 1s `MinGap` waits between.
  The requests of a split poll take at least as long together as the one request would,
  so a rejoin cannot land back over 10s unless GitHub slowed down again in between.
- **Per document.** The dashboard poll, the project lists (`PollProjects`, two searches)
  and the closed-month stats (`PollStats`, counts only) each split and rejoin by their own
  requests. The closed months are asked again at once after a timeout, split; any other
  failure still waits for the next stats.
- **Cost.** A split dashboard poll is 5 requests of cost 1 instead of 1, plus 1s between
  them: about 300 points an hour at the foreground interval, only while searches are slow.
- **Sequence and time of a split poll**: the send time is the first request's and the
  request sequence the last one's. A detail fetched between two of its requests is then
  taken as older than the fingerprints, which costs at most one more fetch; the other
  way round could keep a stale detail for a cycle.
- `pollPlan.only` limits `build()` to some top-level aliases and declares only the
  variables those use (GitHub refuses a declared variable that is not used).

## Checked

- Unit: `poll_split_test.go` (the parts of a plan cover exactly its fields and variables;
  a fake GitHub where each search takes a set time and a request over 10s is a 502: split
  on timeout at full size, split ahead at 8s, rejoin when fast, halve only when one search
  times out, closed months).
- Live, against api.github.com while it was slow, with the store forced to split: the
  dashboards and project lists filled; the dashboard poll with stats was 6 requests of
  0.6-2.8s (12.9s together, so a certain 502 as one request). The unsplit closed-month
  request in that run took 10.4s and got a 502, which is why it splits too.

## Gotchas

- Tests that answer `PollStats` or `Poll` from variables: a counts-only request has no
  repository variables (`r0o`, `r0n`). The fake reads the repository from the search text.
- GitHub being this slow is not a short blip. On 2026-12-02 an unsplit poll kept getting
  a 502 on every try from 09:03 to at least 10:46, and at 10:50 each search still took
  about 2s (8.5s for the four). It took 90 minutes on 2026-10-22. So a poll can stay
  split for hours, at 5 requests a cycle.

## Where the evidence is from

Everything measured above (the log, the timings, the live run) is from the development
machine and its GitHub account. The report came from another machine, on a corporate
network and another account, whose log was not read. The message it showed
(`github timed out computing the query: Bad Gateway`) is only produced for a 502 or 504
on a request, so one of two things happened there:

1. GitHub's 10s limit, as measured here. The split answers it.
2. A proxy or VPN gateway answering 502 itself after a reconnect, before it can reach
   GitHub. The split does nothing for that, and before
   `fix-gh-fast-gateway-error-is-network.md` it was treated as (1): searches halved, then
   the poll's backoff of up to 15 minutes, which no wake clears.

The line that tells them apart is the debug `github http` line (or the time between two
`gh poll failed` lines that follow a retry): a 502 after ~10.4s is GitHub's, one after
milliseconds is not.
