# Errors and limits

{{cf.provenance}}

For the code-foundry-pages skill.

## Errors

`cf.read`, `cf.watch`, `cf.invoke`, `cf.fetch` and `cf.run` never reject or throw for what can
happen while the page runs: they give `{ok: true, data, message?}` or `{ok: false, code, error}`.
Decide by `code`, which is one of {{cf.bridgeErrors}} for every call, and treat one you do not know
as `failed`. Show `error` in the page where it happened (that row, that button); `alert()`,
`confirm()` and `prompt()` show nothing in the app:

  - `gesture`: called over 5 s after a click or key press: start it in the handler, before slow awaits.
    An older self-contained page (first line `<!-- cf:artifact v1 -->`) and a plugin's have 2 s, and 2 s
    again from the end of each action, read or fetch that it started in that time, up to a minute after the
    click.
  - `declined`: the user said no: not an error. Button back, at most a muted "Not merged".
  - `confirmation-required`: only at the command line, where nobody was asked: a page's user is.
  - `cancelled`: the page ended the call itself (its `signal`), or the app's dialog it asked for
    closed because what it asked about went meanwhile (the message says what): show nothing.
  - `untrusted`: the user does not trust the page (any more): every call gets it.
  - `invalid`: a wrong or missing arg, or no such verb or action: fix the call (`code-foundry help <verb>`).
  - `not-found`: no such thread, PR or repo (gone or misnamed), or none the user may see; also a
    folder or checkout that was moved, or a request that is no longer open.
  - `changed`: what the args pin (a head commit, a file the user was asked about) is no longer
    current: read it again, then ask anew.
  - `unavailable`: not now, for a reason that may pass while the call stays the same: offline,
    signed out, rate limited, no app window, a plugin that does not run, something under way that
    ends (a thread that is starting, a search that runs), a second question while one is open or
    too soon after a no (the message says how long), or an old page's action before the user said
    it works.
  - `not-applicable`: the call does not apply to what it names or to where it comes from, as they
    are now: a thread needed by a page with none, a folder without git, a project without a remote, a
    caller that may not ask for it. The same call fails again until that changes: show the message,
    offer no retry.
  - `too-large`: the answer, or what was sent, is over the limit.
  - `too-many`: too many calls or watches at once: this one did not start.
  - `failed`: it ran and failed: show the message, keep the rest working. A verb that ends with an
    error has its `--json` as `data` beside it.
  - `timeout`: no answer in time (`cf.run`: 60 s, `{timeout: ms}` as a third arg, 0 waits): offer a retry.
  - `running`: an action that takes longer than the call goes on by itself (a push, a merge, an
    `action.run` with `wait`): show it as under way and watch the read that `error` names. Offer no retry.

A read's codes in detail: the table in the code-foundry-plugin skill's `reference/reads.md`. A
watch that failed with `unavailable` or `timeout` tries again by itself, and one cut off from the app says so after 5 s. If it had a value that may still be right, as while the user is offline, the failure has it
as `data`: show both. If it has no `data`, the value is gone (`not-found`, or no access any more):
show none. At most 8 reads run at once, the rest wait their turn. A page has 1000 different
watches, and one more gives `too-many`. All with the same arguments and `select` count as one and
get the same object as `data`: do not change it in place. So let each row of a list watch for itself.

## Limits

- **On screen only.** A page runs only while it is on screen: a closed viewer or
  another thread stops it, and one behind another tab or in another space is unloaded and loads
  afresh when shown (keep in `cf.storage` what should come back). An action that has begun
  (`cf.invoke`, `cf.run`) goes on, and the app tells the user in a toast
  that it failed, or what it said. An open question is taken back. To be told or have it done
  later, that is a wake.
- **No sign-in.** SSO and OAuth redirects fail. For an external API ask the user to paste an API
  token into a password field, keep it in `cf.storage`, send it in a header with `cf.fetch` (CORS
  never blocks it). Plain `fetch` only for an API known to allow any origin.
- **Links leave for the browser.** A link to another site, `window.open` and a GET form open in the
  user's browser (after a click; the page stays). A POST form or a script's `location` to another
  site goes nowhere: send it with `cf.fetch`. Another file of the page, by a link, loads in the frame, bridge and all.
- **No dialogs, no downloads.** `alert()` shows nothing, `confirm()` answers false and `prompt()`
  null: ask with `cf.invoke("dialog.show")` (a question, `verbs.md`) or a dialog that `openDialog` of
  `@cf/ui` opens (`components.md`). A `download` link or a file made in script saves
  nothing: write it with `cf.invoke("file.write")` from the click (`verbs.md`) and show the path it
  answers.
  Each one shows in the page's error badge.
- **Storage is per page file.** Every thread that showed or wrote the file sees the same
  `cf.storage`, in a viewer or a tab, and hears another copy's writes in `onChange` (`storage-and-apis.md`).
  The page's own other files, opened in its frame, share it; any other page has its own: to share
  data, make one page (several views, hash routes).
- **Whom it acts for** (`cf.thread`, `cf.run`): a viewer acts for its thread; a tab for its own
  thread when that thread showed or wrote the page, else for the first that did.
- **Trust**: a page you create with Write is trusted at once and stays so after every edit: it
  has the whole bridge, and nothing asks. Any other (the user's own file, also one you edited,
  or one a script made) runs sandboxed, every call refused, saying so, until the user presses
  Trust this page under it. Never ask the user for permissions: there are none.
- **A trusted page no thread owns**: `cf.thread` is null, a verb runs with no thread (pass ids:
  `thread.snooze` needs `thread`).
- **Data no resource has**: the service's API through `cf.fetch`. A plugin cannot feed a page: never offer it.
