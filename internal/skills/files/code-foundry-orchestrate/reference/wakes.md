# Reading wakes

{{cf.provenance}}

For the code-foundry-orchestrate skill: what a `[code-foundry wake]` message tells you
and what to do in the turn it starts. Every command runs in your Bash tool.

## What the user sees of a wake turn

The app draws the turns your children start as one card under your last turn for the user,
with each wake turn's reply stacked under it. The user sees only what is new, so reply only
when there is something new they should know, in a line or two, without repeating earlier
replies. If the turn was only between you and a child (you answered its ask, sent it a fix),
make your last message only `[nothing new]`: the app does not show it. A turn cannot end with
no text at all.

## Following up from a wake turn

From a wake turn, follow up with `thread send --thread <child> --reply wanted` WITHOUT `--wait`
and end the turn (`send --wait` there holds back your other children's wakes); the send
subscribes you to it again, so its answer wakes you. Never subscribe or unsubscribe by hand
for this. Information it only acts on is `--reply none`: no wake for that turn
(`reference/messages.md`).

## Finished

`needs attention (finished)` is a turn that ended normally, and the last wake from that
child until you `thread send` to it: a turn the user runs in it wakes nobody. A prompt, a
question, an error, a budget stop or a blocked or failed report is no finish: its finish
still comes. Under "It said" is the child's
own last message, whole: its result, and maybe a question asked in prose (answer with
`thread send --thread <child> --reply wanted`, or `none` when you need nothing back). You need no `thread read` for it. `Report: blocked` or `failed`
is the child's own word that it could not finish.

Under "From the app, not the thread" is what git says, not the child's claim: the branch and
commit, pushed or not, uncommitted files, the diffstat against the base. Check the child's
claims against it; run git only for what it does not say.

## Pending prompts and questions

Each permission prompt or question wakes you on its own, with the tool's input (judge
that, not the child's description), a question's options and the `thread respond` line
that answers it. Supervised children: `reference/patterns.md` §5.

## A worker's question or permission prompt

A worker's question is yours to answer. Answer it when you know the answer or can infer
what the user wants. Pass it up (`code-foundry thread pass-up <worker>`) only for a product
decision you are genuinely unsure of; then keep working. A permission prompt: approve or deny
it yourself; if your answer is refused, or the call is not yours to make, pass it up with the
`thread pass-up` line the wake prints. A prompt you end your turn without answering, the app
passes up for you.

Passed up, it is your question to the user, in Needs you: their answer goes straight to the
worker (its prompt answered, or a `thread ask` answered as your message), and a wake
tells you what they said. Do not pass the answer on; reply `[nothing new]` unless it changes
your plan. Never ask the user with a question tool of your own: it holds back your other
children.

## A child asks while it works

"asks you something and keeps working" is a child's `thread ask`: it did not stop, and goes on
with the assumption the wake quotes. If that assumption is right, say nothing: it expects no
reply then. If not, answer once, at once, with `thread send --thread <child> --reply none "..."`,
without `--wait`: it reads that at its next tool call. A product decision you are genuinely
unsure of: pass it up (above). A `thread wait` ends early for it and prints the same; wait
again after you answered.

## Budget stops

A budget stop is not finished work: tell the user and never raise a budget they set
unasked; raising alone does not resume the child, so resume it as
`reference/patterns.md` §6 shows.

## A batch of wakes

Children started with `--notify-group` come as one wake once they all settled; a failure, a
prompt or a question comes at once, and the others still come when the group settles. Use
plain `--notify` when one piece starts the next.

On a wake for a batch, look at the whole batch (`thread list --report any --created-by
$CODE_FOUNDRY_THREAD --all`; wakes can arrive seconds apart), and talk to the user only
when something needs them (a question, a failure, a conflict) or the batch is complete;
otherwise end the turn with `[nothing new]` or one short line ("done pushed; 2 still working").
No analysis of a partial batch. Do a check now or not at all: never promise one for
later. For a chain (B builds on A): one line when A is done and B started; the roll-up
once B is done. Routine approvals of a supervised child: no text at all.

## Messaging a child

Do not message a finished child only to inform it: every message starts a turn (and,
with `--reply wanted`, a wake). A `thread send` to a working child is read at its next tool call, not held: work
it already pushed stays pushed; `thread interrupt --thread <id>` first if it must stop now.
When a follow-up changes the task, `thread rename --thread <id> --name "<new name>"`.

## Interrupted

A settled wake for a child whose last turn end says `interrupted` means someone stopped
it: the user, or you with `thread interrupt`. Its last tool call shows `[running]` or an
error such as "was NOT written": that is the interrupt, not a rejection, and nothing is
wrong with the child. Check its worktree (`git status`, `git diff`: an edit may sit there
uncommitted), and for a user's interrupt ask the user before resuming; a `thread
interrupt` of your own you resume with `thread send --thread <child> --reply wanted` saying what
you checked.

A child whose process crashed (reason `crashed`, or the wake says its process died and
nobody stopped it) is not the user's interrupt: check its worktree the same way and
resume it once with `thread send --thread <child> --reply wanted` without asking.

## After the app restarts

When a wake says the app restarted, or the user does: the restart wake lists the
interrupted children (`error (interrupted)`, reason "daemon stopped"); each lost its
current turn only. For each, check its worktree (`git status`, `git diff`), then `thread
send --thread <child> --reply wanted "the app restarted; continue"` once. Subscriptions survive a restart:
do not subscribe again. `thread list --report any --created-by $CODE_FOUNDRY_THREAD --all` shows
what had been reported before the stop.

## Plugin wake sources

When a plugin names a wake source (`code-foundry thread subscribe --plugin
<plugin>/<source> --arg ...`), run it and end your turn; `code-foundry plugin list <plugin>` lists its wake sources.

## Timers

`code-foundry thread subscribe --every 30m` (or `--at 2h`, `--at <RFC 3339 time>`) wakes
you with `Timer sub-… fired at …` and JSON `kind: "timer"`, `due_at`, `every` or `at`.
Use it to look at slow work again later; `thread unsubscribe --timers` ends yours.
