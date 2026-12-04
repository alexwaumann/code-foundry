# Thread info card: the checks-running mark

A linked pull request's row marked running checks with a stock spinner (`LoaderCircle`,
`animate-spin`). A user asked for the circle dot instead.

- Running checks are now lucide's `CircleDot` in the warning colour, still: the mark the Pull
  Requests list and its checks badge already use for the same state (`prs/PrBits.tsx`
  `ChecksBadge`, `prs/PrRows.tsx` `ci_running`).
- Sketched against the app's dashed working circle (`StatusCircle`, as the pull request page's
  readiness cards draw it); the user picked the still dot.
- The three marks carry `data-check` (`ok`, `failed`, `running`) for tests.
