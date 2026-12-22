# The plugin contract before 1.0

What the first stable release publishes of the plugin protocol cannot be taken back, so the parts
that were unclear, unused or named twice changed first. The protocol number stays 2: it is in no
stable release yet.

## A version for a newer app says so

`minHostVersion` is read before the rest of the manifest (`foreignManifest`). A release for a newer
Code Foundry may have a scope, a menu or a whole shape that this one does not know. It used to fail
as "unknown scope", in a release that nobody can correct any more. Now the answer is "needs Code
Foundry X", for a linked folder, an install, an update and a plugin already on disk. A manifest of
this protocol whose minimum is met is checked as strictly as before.

## Names

* One rule, `hostkit.ValidName`, for a plugin, its commands' parts, arguments, surfaces, wake
  sources, pages, actions and requests. A plugin without commands could be called `1password` or
  `a--b`; it could then never get a command.
* `hostkit.ReservedNames` also has the roots of the host's facts, and the verbs and roots that it may get.
  A fact root taken after 1.0 would take over the facts of a plugin with that name. Two tests hold
  the list to the facts and to the `plugin.*` verbs that there are.
* A plugin that was installed under a name that is no longer good is listed with the reason and does
  not run. It can be removed, and its secrets too: those paths take the old rule
  (`registry.InstalledName`).
* The mock gets the reserved names from `mock/gen/plugin-names.json`, not from a copy.

## Checksums

A GitHub release needs `checksums.txt`, which `pluginpack` writes. Without it, or without a line for
the tarball, the install is refused. The four other file names and the file with a lone hash are
gone. A folder is linked and never downloaded, and a repository without a release was refused before,
so neither changed. The hash protects against a broken or swapped file, not against the author.

## One word

* A pull request as a value is `pr`: menus, view roles, targets of subscriptions, what a snooze waits
  for, the `kind` of a wake. `contractlint` refuses `pull-request` as a value. The database and the
  settings file keep `pull_request`, and `publicvalue` translates where a value leaves, so what is
  stored loads untouched. Wakes in old transcripts keep the old word; nothing reads it.
* Not values, and left alone: the operation `thread.pull-request-owner`, and the Settings section and
  help topic `pull-request`, which are made from a category's title.
* A thread and a terminal of a plugin have a `name`, as they do everywhere else. The toast level is
  `warning`, as a notification's is. A notification's action has `confirm: "ask" | "yes"`, the words
  of `host/invoke`; what is stored of it is unchanged.

## Taken out

Surface `placement` (one value), wake `scope` (only described), `initialize`'s `narrow` and the
plugin's `capabilities` (never read), `receivers` in the answer to a question. An old manifest that
has them still loads, with a warning for each unknown field.

`UiContext.view` and the fact `view` named the app's own views, which are no contract. The view also
decided what a command took its caller for: a plugin that passed it on was the app's window, one that
did not was the CLI of the thread in its context. Now the origin decides. A plugin is never that
thread (`askingThread`): what it archives, sends or remembers is not signed by the thread, does not
wait for its turn, and is not held to what one thread may do to another.

`SurfaceOpen.facts["pr"]` was no fact. The surface's context has `repo` and `number`.

## One word for an operation's name

An operation of a page has a `name`: in `Page.actions`, in `Page.requests`, in `surface/act` and in
`surface/request`. It was `key`, a bare string, `action` and `name`. `requests` is a list of objects
as `actions` is, so a request can get a label or a read-only mark without a break. In Go a page
declares `PageAction` and `PageRequest`, and the surface receives `SurfaceAct` and `SurfaceRequest`
(`SurfaceRequester` handles the latter). `plugin surface --model --json` prints the same objects.
The page's own `snapshot.actions` and `snapshot.requests` stay lists of names: a page asks whether
one is there, and knows what it means.

## One Go method per call

A method of `pluginsdk.Host` takes a context and the params struct of its call, and returns its
result struct. A field that a call gets later is then a field, not another method: `InvokeAsk`,
`InvokeYes`, `ToastIn`, `ToastWith`, `ReadTerminalWith`, `FireWakeNotify` and the five typed forms of
`SetContext` had come about that way. `Toast` and `SetContext` take a context too, though they are
notifications: a cancelled one sends nothing. `WakeFire.Payload` is any value, which the SDK encodes.

`TestHostMethods` holds each method to this and lists the exceptions with their reasons:

* `Secrets()` reads and writes by key. A key is all that these calls take.
* `UpdatePage` takes the instance and the `Page`. The call's `view` is raw JSON, whose size the host
  checks before it reads it, and a plugin should not have to encode it.
* `Read` and `Watch` are functions with a type parameter, which a method cannot have.

## Unpublished

Nothing outside this repository used these, so they went rather than be frozen:

* `surface/companion` and `Host.Companion`. The page operations `companion.*` do the same, with a
  type each, and a companion opens from a click, which is the page's.
* `secret/requestAccess`, `getShared` and `replaceShared`: one plugin reading or replacing another's
  secret, with the section in Settings where the user decided. The record of decisions
  (`plugin-data/.credential-shares.json`: names, no values) stays on disk and is not read. When this
  comes back it needs a new file, so that an old yes is not taken for a new one.
* `view/update` as a notification. The SDK only ever sent the request, and the notification lost the
  host's refusal of a page.

## Facts

`thread.pr.url`, `.number` and `.repo` are of the same pull request, the thread's first.
`thread.pr.urls` lists all.

## Secrets

`secret/changed` also comes when a secret is saved: by the user in the editor. Then it has no
`deleted`. A backend is not told of what it did itself.

## The session environment

Without a scope every thread gets it. It used to be every thread with a project, and
`{noProject: true}` meant everywhere, so the one flag that sounds narrow made it wider. A scope now
lists exactly the threads that it is for. This is not less safe: an enabled plugin runs with the
user's rights and can write any file that a thread reads, and the user saw that when they enabled it.
What was stored is the plugin's last push, and is read with the new meaning, as the same push would
be today.
