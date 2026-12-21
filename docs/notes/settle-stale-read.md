# A page's action does not settle on a network read from before it

## The race

`TestPullRequestActions/pr.review.request` (gh) failed once in `make starve`, and once in 96 runs
of the story eight at a time at background priority. The reply to the request showed the
reviewers from before it, though the store already had the new ones in memory (`wrote`).

When the action resolved, the page's feed of `pr.reviewers` had a read under way that waited for
GitHub and had begun before the write. `SettlePageWatches` let go of every feed whose read waits
for the network (`settled`: `reading && waits`). That read could only bring the old value, and
the next one, from memory, came after the reply. A reply with a value that its own action changed
breaks the page contract: a page's watches show what its action changed before the action
resolves.

## The fix: the next read overtakes the stale one

`settled` now excuses a feed only for a network read that began after the change it waits for
(`asked >= n`). For one that began before, it calls `resourceFeed.overtake`:

- The read under way is cancelled, and the next one begins at once. For a gh read, the
  cancel is the caller leaving (`Store.abandon`): a queued read with nobody waiting leaves the
  queue, and one in flight only loses this caller.
- Each read has a number (`reads`), and its own context, made from the feed's. A read that is
  no longer the last one drops its result, and its `waiting` call is ignored, so it cannot
  mark the new read as waiting for the network.
- The overtaking read always reads (`must`). The stale read's looks at the disk were taken
  before. Without `must`, they would leave the new read's looks with nothing to find, and the
  feed would keep a value from before the stale read.
- It is the same as any read: if it has the change at hand (the store's memory), the page waits
  for it. If it waits for the network too, the feed is excused, because that read began after
  the change.

Why this is sound:

- **Shared state.** A read says it waits only from inside `read.run`, after `listen` and
  `looked`. Those write `listens` and `looks`, the only feed fields that a read uses outside
  the pool lock. So the read it overtakes is past them, and the two never share them.
- **Restarts are bounded.** The new read's `asked` is at least `n`. So a settle overtakes a
  feed at most once per change it waits for, and a feed that changes all the time cannot be
  restarted over and over.

## A, and what it would have cost

The simpler fix, A, was only to stop excusing a stale network read (`asked >= n`) and wait for
it. It would hold the reply for the rest of the stale read and then the next read, up to
`settleWait` (1 s). In the table case below, A's reply comes after about 492 ms: the 491 ms that
the stale read had left, then a 1 ms read. With overtaking, the reply comes after 1 ms. A
network read at GitHub takes hundreds of ms, so A would make the actions that change a GitHub
read slower in the common case where the store has the value in memory. A was not needed.

## Tests

`TestPageSettles` has two new cases, and both fail on the old `settled`:

- **A stale network read, then a local read.** The reply is at 1 ms with `far: a1`. Before the
  fix: `far later`, and the value only 491 ms later.
- **A stale network read, then a network read.** The reply is at 1 ms with `far later`, and the
  value comes 500 ms later, from the overtaking read. Before the fix it came at 991 ms, after
  the stale read and then another.

## Proof

- **Stress.** 96 runs of `TestPullRequestActions` in two rounds of eight test binaries side by
  side, each with `-test.count=6`, at `taskpolicy -b`: 0 failures. Before the fix this was 1 of
  96.
- **Starved rounds.** Four rounds of `make starve`, all green.
- **Packages.** The plugin, gh, daemon, daemontest and api packages pass with `-race`.
