# The public contract

What plugins, pages and scripts are written against: `pluginsdk/pageapi` (operations, records,
values), `pluginsdk` (the Go backend's protocol and the manifest), the page SDK, the bridge of
HTML pages, and the CLI (verbs, flags, `--json`). A name in it cannot be changed later without
breaking somebody, so it has rules, and the same thing is called the same everywhere: who has
learned one part can guess the next.

`cmd/contractlint` holds the declarations to them, in `make go-lint`: it loads the operations,
the command registry and the plugin protocol, and prints `file:line: what is wrong; what to write
instead (rule)`. The protocol it reads from `pluginproto.Methods()`, which gives each method's
direction and its params and result types (a test there keeps every `Method*` constant of
`hostkit` in it), and the manifest from `pluginsdk.Manifest`, as what the plugin's author writes. What the plugin writes, the params of its calls and its answers to the host, is held to the
rules of arguments; what the host writes, to those of results; a type written both ways is a
record, held to the rules of results. A field's doc is its `doc` tag, else its Go comment. A rule
is an entry in `rules.go`, a word one in `words.go`. It refuses every declaration that breaks a
rule; there is no list of exceptions. A rule that is wrong for a name is changed, in `rules.go` or
its word table, with the reason beside it, so that the next name like it is judged the same way.

**The Go module's promise.** A plugin's Go code names what `pluginsdk`, `pluginsdk/plugintest` and
`pluginsdk/pageapi` export, so from v1.0.0 on a version of the module builds what an earlier one of
the same major version built. One major version is for one protocol: v1 for protocol 2, v2 for 3
(`TestModuleVersion`). `pluginsdk/api/*.txt` lists what is promised, each name with its declaration
and, for the first two, what its doc begins with; `TestAPI` fails when a package and its file differ, so
a new name is seen in the diff, and when a name has no doc, a type of `pluginsdk/unstable` shows, or
a variable could be set by whoever imports it. `make sdk-api` writes the files after an addition
and refuses to take a line out; `make sdk-api BREAKING=1` does, which before v1.0.0 is a decision and
after it needs the next major version.

* What only the app uses goes in `internal/`; what the app and the SDK both need and no author
  does goes in `pluginsdk/unstable`, which any release may change. No plugin imports it.
* An operation of `pageapi` that is removed would break the build of a plugin that names it. So an
  operation the app cannot serve any more keeps its declaration, marked Deprecated, and fails with
  `not-applicable` until the next major version, which no watch asks for again. The package also
  has what the app reads the declarations with (`Operation`, `Field`); each such name says that it
  is outside the promise, and the file lists them apart, by name only.

* **Values** are lower case with hyphens and without their type's name (`needs-auth`), so that they
  read the same in a page, a flag and a `when`. One idea has one word: `queued` or `pending`,
  `running`, `done`, `failed`, `cancelled`; a thread wants `attention`; a pull request is a `pr`. What GitHub says keeps
  GitHub's word (`timed-out`, `completed`), because people know it from there (`gitHubs`).
  A report is `finished` (and so is what waits for one, `thread.subscribe --until`): its thread is
  idle, the work in it is finished (`kept`).
  `internal/publicvalue` is where a value gets its word and is read back, for pages, flags, wakes
  and `when` facts alike. Protobuf messages, stores, the database and recorded wakes keep the names
  they have, so nothing stored is rewritten; a wake in a transcript from before the words were
  short is read in both spellings. A word that GitHub or Claude Code added since is left out, and
  the rest of the read is still given.
* **What is not set is left out**, never `unspecified`, `""` or `0`: nobody then has to know which
  value means none. A `0`, `false` or `""` that means something stays. A list is always there, `[]`
  when it is empty, so that nobody has to check before going through it. A text that can be `""`,
  as of what somebody wrote, says so in its doc, and `publicrecord.RefuseUnset` has the tests of a
  whole daemon refuse any other.
* **JSON is given as JSON** (`report.data`), not as a text that the page parses. Only what can be cut
  is text, as a tool's `input` and `result`: half a JSON value is none.
* **A name says what its value is**, and what only the app's own window needs is in no record: a
  thread's id is `createdByThreadId`, a plugin's name is `plugin`, and there is no `owner` whose text
  says which kind of owner it is.
* **An id is never another thing's later**, also after a restart: a page keeps one for longer than
  the app runs. One that counts from 1 has something of its run in it (`operation.Journal`).
* **A closed set of values is a type** with `Values()`, not a text whose doc lists them, which no
  page's compiler reads. Two types with the same values are one type, unless those are only the
  states of something that runs.
* **An argument is named for what it names** (`project`, `thread`, `repo`), since it may take more
  than an id. A result has the id (`projectId`); a thing's own is `id`, and so is the argument for
  the one thing that an operation is about. `repo` is always `owner/name`; nothing is a slug.
* **Yes/no names** have no `is` or `has` where a noun or an adjective says it: `draft`, `resolved`,
  `bot`, and in `when` `thread.pr`, as `thread` and `project` say there is one.
* **How far a thing is, is its `state`** (a search, a subagent, a tool call, a notification, a step
  of a setup), and there is one of it. A `status` is only what stands beside a state or what
  somebody says (`name-status`, with the types in `words.go`): what a thread does while its `state`
  says whether its process runs, what an open pull request waits for, what its report says, what Git
  says of a file, what GitHub calls so.
  Something that is not as it should be and still goes on is a `warning`, never `warn`, in a log's
  level as in a card's.
* **Times** end in `At`, or in `Until` if something lasts to then (`snoozedUntil`). A bare `at` is
  only what something is set for (a follow-up, a timer); when it came to be is `createdAt`, and
  anything else has its verb (`archivedAt`, `name-at`). What ran has `startedAt` and `endedAt`,
  whatever it was. A time is RFC 3339 in any offset, and readers compare
  instants: Ember writes the user's.
* **Bytes** are `contents` (base64) with `mime`; text is `text`. Numbers are numbers, never text. A
  token that is only compared is `etag`; `revision` is a number that counts. What a plugin's page
  declares itself (its model, a request's reply) is that JSON as it is (`json.RawMessage`).
* **A setting's value is the JSON its type says** (`pageapi.SettingData`): a number, a boolean, a text,
  or an array of texts for a `list`, wherever one is given (value, default, option, the value
  another setting depends on). Inside the app it travels as text (`internal/settingvalue` has every
  form of it). On a command line a list is one argument with commas between its items, `""` for the
  empty one, and in `cf.run` an array. The words of the settings follow the rule of values too; their
  keys do not, since they are the names in the user's file.
* **What was fetched** says how fresh it is in the same fields everywhere: `fetchedAt`, `refreshing`
  and `error`.
* **A list that can be cut short** is `{items, more, total?}`, with `next` where it has pages, which
  the next call takes as `after`, so one function can go through any of them. A list that is read
  both ways, as a conversation is from its end back and from an item on, has `before` and `after`
  in place of `more` and `next`: each is there when there are more at its end, and the call takes
  it under the same name. One blob that was cut by its size says
  `truncated`, as everything does that is not whole (`name-truncated`): an item of a conversation,
  a line.
* **There is one way to read on** (`paging`), and what an answer gives is what the next call takes.
  A list goes on with a text, `next` as `after`: a cursor that nobody computes, since a number would
  skip or repeat an entry once the list changed. Where the order can change between two pages
  (`skill.search`, `file.infer`), the cursor also knows the last entry, and the call is refused as
  `changed` when that one is at another place. One text or file goes on with a number, `next` as
  `offset`, and with the `etag` where it could be another one by then (`diff.get`, `file.read`).
  Output that is read from its end back (`action.output`, `terminal.text`) says `before` while
  there is something earlier. All of these are left out where nothing follows, so that a loop
  ends. What to go on from later, when something new has come, is another thing and has another
  name: `mark` (`thread.read`, `file.read`), which is there at the end too. A list without `next`
  has no pages: it says `more`, and who wants more gives a larger `limit` or asks for less.
* **A result that is one list has it in `items`** (`list-named`), also a list that is always whole:
  who can go through one of them can go through each, and it stays so when one is cut short
  later. It is an object, never a bare list (`list-bare`), since an array can gain nothing, not even
  that there is more of it. What is about the list stands beside `items` (`unseen` of
  `notification.list`, `pluginsDir` of `plugin.list`). A result with several lists names each for what
  is in it (`theme.list`, `ember.followup.list`), and so does a record that has a list among its
  facts. A `<thing>.list` gives its list in `items` all the same (`memory.list`, beside its limits;
  `mcp.list`, beside whether Claude has told it the servers). A field that is a list,
  always whole, is an array, and the lint refuses one whose doc ends it at some number ("at most 20").
* **A yes/no flag that is given is a value.** `--open=false` closes, however often it is said; only
  a call without the flag toggles, where a verb toggles at all. So one yes/no is one flag, never two
  for its two sides (`flag-pair`): with `--close` beside `--open`, nobody can guess what
  `--open=false` does.
* **A yes/no is named for its yes** (`flag-negative`): `--on=false`, `--clone=false` and
  `--requested=false`, not `--off`, `--no-clone` or `--withdraw`. `--no-project` beside `--project`
  is another matter: it chooses none, where the other names one.
* **A filter means one thing in every list** (`filter`). A yes/no asks what its name asks: `pinned`,
  `snoozed`, `sidebar` and `needs` give with true only those that are, with false only the others, and
  without it both. What a list leaves out by itself is no yes/no, since true reads as "these too" and as "only
  these", and a wrong guess was a wrong answer and no error: `archived`, `resident` and the like take
  `include` or `only` (`pageapi.Inclusion`). `all` leaves nothing out. Several of something are a
  list (`labels`), on a command line a flag that is given more than once or with commas between. An
  empty list is `""` where one is set, and no word stands for it (`empty-word`).
* **The thing acted on comes first**, then what is done to it: `space rename <space> <name>`
  (`thing-first`). A thread's verbs take theirs as `--thread`, since it is mostly the caller's own.
* **What differs only in a direction, a default or an off switch is one verb with an argument**:
  `pane focus left`, `tab close --others`, `tab rename --auto`. A key and a palette row are a call with
  its arguments (`Command.Rows`), so they need no verb of their own.
* **Where a tab or a pane goes is said one way** (`placeArgs`): `pane` with `index`, a place in its
  strip; or `beside` a tab, a pane or a thread with `edge`, a new pane there; or `outer`, a new pane on an
  edge of the whole pane area; with `size` for a new pane, and `focus`. A page names no pane: of these it gives
  `focus` at most, as to `thread.open` and `artifact.open`.
* **What a verb starts, another verb ends** (`thread.subscribe`, `thread.unsubscribe`), and one alone: no
  flag of the first does it too.
* **A thing has one shape, wherever it comes from.** A commit is a `Commit` from git and from GitHub
  (`sha`, `subject`, `author` with `name`, `email` and `login`, `authoredAt`, `committedAt`), and what
  only a checkout knows is beside it (`CheckoutCommit`). GitHub keeps its words for values (above),
  not for the names of fields that git has too: its `headline` is the `subject`, so that one component
  shows either. Somebody whose account was deleted is left out, wherever a person can be.
  What a thread waits for is a `WaitTarget`, in subscriptions and in snoozes: its `kind`, and the
  parts that say which one it is (`repo` and `number`, `plugin` and `event`), never one text whose
  form depends on the kind.
* **A type is named for what it is** (`PullRequest`), not for the call that gives it, because the next
  call gives it too.
* **One read has one name.** What a page reads as `settings.get` the CLI reads as `settings get`, and no two
  reads give the same record (`read-twin`): the threads of a plugin are `thread.list` with its name,
  not a verb of their own. A read of many things is `<thing>.list`, and a read of one of them is
  the same list with that thing as its argument (`plugin.list {"plugin": …}`,
  `theme.list {"theme": …}`), so that the two give the same record; one that is not there is an
  error, not an empty list. A `<thing>.get` stands beside a list only where it tells more about one
  than the list does (`pr.get`), or reads a thing that has no list (`settings.get`). `show` takes
  somebody somewhere, as `open` does (`diff.open`), so nothing that only reads is called that
  (`read-show`). A name that is a part of another's family is under it (`thread.find.next`, beside
  `thread.find`). Two reads of the same subject with different records are two things and keep two
  names: `thread.list` gives threads, `thread.read` what was said in one.
* **Same name, same thing.** A command and a page operation that share a name take the same arguments
  (`deleteBranch` is `--delete-branch`), with the same defaults, and give the same JSON. A flag that makes sense
  at a command line alone (`--follow`) says so with `CLIOnly`. What only the app sets is no part of
  the contract and is marked `Internal` (`internal/command`): a flag whose doc says that the app sets it is refused
  (`command-internal`). Every command declares what `--json`
  prints (`Command.JSON`, checked on each `Invoke` in a test). That is never a protobuf message:
  those change with the app's insides. A command's text and its `--json` come from one answer, so
  the two never disagree: a command with a read of its name (or that lists what a read lists)
  asks that read once and builds its text from the read's value (`readOnce` in
  `internal/command/same_read.go`), or makes both of one answer of the app with the read's own
  converter in `internal/publicrecord` (`thread.list`, `thread.search`, `ember.task.list`). What the
  text would show and the read lacks is either added to the read, when a page would want it too,
  or left out of the text. A command that makes or changes a thing prints it as the change answered it
  when that answer is the record (a thread, a project, a workspace: `publicrecord`), else as the
  read of it has it, read through the same operations (`changed` over `readOperation`). A change
  that is made never fails because that read did: the command then succeeds with its text, no
  JSON and a warning naming the read, so that a caller does not make the change again. A command
  that gives a record a read has (a thread, a transcript item) builds it with
  `internal/publicrecord`, which the reads use too. Both are written by `publicrecord.Encode`: a
  list is never null and a time is spelled as protojson does, in the offset it was given: a record
  of the app's own is in UTC, Ember's in the user's zone, and a read and its command agree. The
  one exception is `events --json`, the daemon's internal events as they are: diagnostic output
  without a promise, and its help says so.
* **A failed call with `--json` prints one object**, `{"error", "code", "data"?}`, on stdout: the
  message, why it failed in the codes of `pluginsdk/pageapi/errors.go`, as a page gets them, and
  what the command declares, if it has that all the same (which threads of several were archived,
  what `page.check` found, what an action printed). Stdout has what the command declares if and only
  if the exit code is 0. `cli.finish` (`cmd/code-foundry/failure.go`) prints every failure, so a
  verb cannot have a form of its own; the daemon says with `CommandFailed.code` why a command's own
  failure was one.
* **Exit codes say what a script has to know**; the rest is the `code`:

  | Exit code | Meaning |
  |---|---|
  | 0 | done |
  | 1 | failed, not found, refused, declined |
  | 2 | the call itself is wrong: the same one fails again |
  | 3 | the command asks first and nobody was there to answer: nothing was done (`confirmation-required`) |
  | 124 | timed out, as `timeout(1)` says it |
  | 125 | a verb that ends with a program's exit code (`action.run --wait`, `action.output --watch`) failed itself |

  In the verbs of the last row every other code is the program's, also 2, 3 and 124
  (`programExits`). What a plugin's command returns as its `ExitCode` is passed on too; its author is
  told to leave the codes above to the CLI. `code-foundry daemon` exits 75 when another one
  has the lock.
* **One client.** A page reads, watches, invokes and fetches the same way in a plugin (`cfView`) and
  in an HTML page (`window.cf`), with one result: `{ok: true, data, message?}` or
  `{ok: false, code, error, data?}` (a failed read or watch keeps its last value), the codes
  declared in `pluginsdk/pageapi/errors.go`. An HTML page also has `cf.run` for an installed
  plugin's own commands: it answers `invalid` for any other name, and names the call of an operation
  (`runsAsOperation`), so that a name has one set of arguments in a page. A plugin backend gets no daemon token: what it needs is a public
  operation or a host call.
* **A version says what it was written for.** A plugin's manifest has `protocol: 2`
  (`pluginsdk.ProtocolVersion`), an HTML page loads its files from `/cf/v1/` (an
  older self-contained one starts with `<!-- cf:artifact v1 -->`). What was written for another version fails in the open: the
  plugin is kept, not started, and says it needs an update; the page is shown and says so once it
  asks the app for something. Nothing old is read as if it were new, and there are no aliases
  for old names. The one exception is what a page loads: the addresses without a version serve v1,
  which is what they always meant, since pages are files on the user's disk that live for years.

The checker sees what is declared. Three things it cannot: the values that a `when` fact or a wake's
payload gets at runtime, a default that is only in an operation's doc if it is no number, and
whether what is given back (`next`, `etag`) is used as its name says.
